/* Minimal libretro frontend for running one core
 * as a standalone WebAssembly module (no RetroArch, no DOM).
 * Linked together with a core by cores/<name>/build.sh.
 * JavaScript calls the fe_* functions below;
 * see frontend/libretro-core.js for a wrapper.
 *
 * One fe_run() is exactly one retro_run().
 * Input is a RetroPad joypad on port 0,
 * given as a bit mask of RETRO_DEVICE_ID_JOYPAD_* ids.
 * Core options keep the defaults the core declares,
 * unless the caller chooses other values with fe_set_option().
 */
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "libretro.h"
#include <emscripten/emscripten.h>

static uint16_t buttons;  /* RetroPad bits, RETRO_DEVICE_ID_JOYPAD_* */
static const void* frame; /* last frame passed to video refresh */
static unsigned frame_w, frame_h;
static size_t frame_pitch;
static uint32_t frames_run;
static enum retro_pixel_format pixel_format = RETRO_PIXEL_FORMAT_0RGB1555;
#define AUDIO_MAX (2 * 8192) /* int16 values (stereo pairs) kept per frame */
static int16_t audio[AUDIO_MAX];
static size_t audio_n; /* int16 values in audio[] from the last frame */

/* Core options. Cores declare them with RETRO_ENVIRONMENT_SET_VARIABLES
 * (when the frontend doesn't answer GET_CORE_OPTIONS_VERSION),
 * each with its values, the first being the default:
 * "Description; default|other|...".
 * A core may declare its options again (fceumm does, at load);
 * values the caller chose are kept separately, so they survive that. */
#define OPTIONS_MAX 1024

struct option {
  char* key;
  char* values; /* "a|b|c" */
  char* def;
};

struct choice {
  char* key;
  char* value;
};

static struct option options[OPTIONS_MAX];
static size_t options_n;
static struct choice chosen[OPTIONS_MAX];
static size_t chosen_n;
static bool options_updated; /* for RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE */

static void set_variables(const struct retro_variable* v) {
  for (size_t i = 0; i < options_n; i++) {
    free(options[i].key);
    free(options[i].values);
    free(options[i].def);
  }
  options_n = 0;
  for (; v && v->key && options_n < OPTIONS_MAX; v++) {
    const char* d = v->value ? strstr(v->value, "; ") : NULL;
    if (!d) {
      continue;
    }
    d += 2;
    char *key = strdup(v->key), *values = strdup(d), *def = strndup(d, strcspn(d, "|"));
    if (!key || !values || !def) {
      free(key);
      free(values);
      free(def);
      continue;
    }
    options[options_n].key = key;
    options[options_n].values = values;
    options[options_n].def = def;
    options_n++;
  }
}

static int find_option(const char* key) {
  for (size_t i = 0; i < options_n; i++) {
    if (!strcmp(options[i].key, key)) {
      return (int)i;
    }
  }
  return -1;
}

/* The value of declared option i: the caller's choice, or the default. */
static const char* option_value(size_t i) {
  for (size_t j = 0; j < chosen_n; j++) {
    if (!strcmp(chosen[j].key, options[i].key)) {
      return chosen[j].value;
    }
  }
  return options[i].def;
}

static bool is_value_of(const char* values, const char* value) {
  size_t n = strlen(value);
  for (const char* p = values;; p++) {
    size_t len = strcspn(p, "|");
    if (len == n && !strncmp(p, value, n)) {
      return true;
    }
    p += len;
    if (!*p) {
      return false;
    }
  }
}

/* The game being loaded, for RETRO_ENVIRONMENT_GET_GAME_INFO_EXT
 * (only answered during retro_load_game). It has no file:
 * the path "game" is only a name. */
static struct retro_game_info_ext game_ext;
static bool loading;

static bool env_cb(unsigned cmd, void* data) {
  switch (cmd) {
  case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
    enum retro_pixel_format f = *(const enum retro_pixel_format*)data;
    if (f != RETRO_PIXEL_FORMAT_RGB565 && f != RETRO_PIXEL_FORMAT_XRGB8888) {
      return false;
    }
    pixel_format = f;
    return true;
  }
  case RETRO_ENVIRONMENT_GET_CAN_DUPE:
    *(bool*)data = true;
    return true;
  case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
  case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
    *(const char**)data = ".";
    return true;
  case RETRO_ENVIRONMENT_SET_VARIABLES:
    set_variables(data);
    return true;
  case RETRO_ENVIRONMENT_GET_VARIABLE: {
    struct retro_variable* v = data;
    int i = find_option(v->key);
    v->value = i < 0 ? NULL : option_value(i);
    return v->value != NULL;
  }
  case RETRO_ENVIRONMENT_GET_GAME_INFO_EXT:
    if (!loading) {
      return false;
    }
    *(const struct retro_game_info_ext**)data = &game_ext;
    return true;
  case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
    *(bool*)data = options_updated;
    options_updated = false;
    return true;
  /* A core reports new timing or a new frame size
   * (after an option changes). There is nothing to set up:
   * fe_fps() and fe_sample_rate() ask the core each time,
   * and each frame comes with its own size. */
  case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
  case RETRO_ENVIRONMENT_SET_GEOMETRY:
    return true;
  default:
    return false;
  }
}

static void video_cb(const void* data, unsigned w, unsigned h, size_t pitch) {
  /* NULL data means the frame is unchanged (a dupe). */
  if (data) {
    frame = data;
    frame_w = w;
    frame_h = h;
    frame_pitch = pitch;
  }
}

static void audio_cb(int16_t l, int16_t r) {
  if (audio_n + 2 <= AUDIO_MAX) {
    audio[audio_n++] = l;
    audio[audio_n++] = r;
  }
}

static size_t audio_batch_cb(const int16_t* data, size_t pairs) {
  size_t n = pairs * 2;
  if (audio_n + n > AUDIO_MAX) {
    n = AUDIO_MAX - audio_n;
  }
  memcpy(audio + audio_n, data, n * sizeof(int16_t));
  audio_n += n;
  return pairs;
}

static void input_poll_cb(void) {}

static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id) {
  (void)index;
  if (port != 0 || device != RETRO_DEVICE_JOYPAD) {
    return 0;
  }
  if (id == RETRO_DEVICE_ID_JOYPAD_MASK) {
    return (int16_t)buttons;
  }
  return (buttons >> id) & 1;
}

EMSCRIPTEN_KEEPALIVE int fe_init(void) {
  retro_set_environment(env_cb);
  retro_set_video_refresh(video_cb);
  retro_set_audio_sample(audio_cb);
  retro_set_audio_sample_batch(audio_batch_cb);
  retro_set_input_poll(input_poll_cb);
  retro_set_input_state(input_state_cb);
  retro_init();
  return RETRO_API_VERSION;
}

/* `rom` must stay allocated while the game runs (cores may keep pointers). */
EMSCRIPTEN_KEEPALIVE int fe_load(const void* rom, size_t size) {
  struct retro_game_info info = {"game", rom, size, NULL};
  game_ext = (struct retro_game_info_ext){
      .full_path = "game",
      .dir = ".",
      .name = "game",
      .ext = "",
      .data = rom,
      .size = size,
  };
  loading = true;
  bool ok = retro_load_game(&info);
  loading = false;
  if (!ok) {
    return 0;
  }
  retro_set_controller_port_device(0, RETRO_DEVICE_JOYPAD);
  return 1;
}

EMSCRIPTEN_KEEPALIVE void fe_run(unsigned b) {
  buttons = (uint16_t)b;
  audio_n = 0;
  retro_run();
  frames_run++;
}

EMSCRIPTEN_KEEPALIVE void fe_reset(void) {
  retro_reset();
}

/* Choose a value for a core option the core has declared.
 * Returns 0 (and changes nothing) for an undeclared option,
 * or a value the option doesn't list. Cores read options when a game
 * loads, and during a game when told they changed (GET_VARIABLE_UPDATE),
 * so a value chosen during a game applies from the next fe_run(). */
EMSCRIPTEN_KEEPALIVE int fe_set_option(const char* key, const char* value) {
  int i = find_option(key);
  if (i < 0 || !is_value_of(options[i].values, value)) {
    return 0;
  }
  size_t j = 0;
  while (j < chosen_n && strcmp(chosen[j].key, key)) {
    j++;
  }
  if (j == OPTIONS_MAX) {
    return 0;
  }
  char* v = strdup(value);
  if (!v) {
    return 0;
  }
  if (j == chosen_n) {
    if (!(chosen[j].key = strdup(key))) {
      free(v);
      return 0;
    }
    chosen_n++;
  } else {
    free(chosen[j].value);
  }
  chosen[j].value = v;
  options_updated = true;
  return 1;
}

/* The declared options: key, values ("a|b|c", the first being the default),
 * and current value. */
EMSCRIPTEN_KEEPALIVE unsigned fe_option_count(void) {
  return options_n;
}

EMSCRIPTEN_KEEPALIVE const char* fe_option_key(unsigned i) {
  return i < options_n ? options[i].key : NULL;
}

EMSCRIPTEN_KEEPALIVE const char* fe_option_values(unsigned i) {
  return i < options_n ? options[i].values : NULL;
}

EMSCRIPTEN_KEEPALIVE const char* fe_option_value(unsigned i) {
  return i < options_n ? option_value(i) : NULL;
}

EMSCRIPTEN_KEEPALIVE const void* fe_frame(void) {
  return frame;
}

EMSCRIPTEN_KEEPALIVE unsigned fe_frame_width(void) {
  return frame_w;
}

EMSCRIPTEN_KEEPALIVE unsigned fe_frame_height(void) {
  return frame_h;
}

EMSCRIPTEN_KEEPALIVE size_t fe_frame_pitch(void) {
  return frame_pitch;
}

EMSCRIPTEN_KEEPALIVE unsigned fe_pixel_format(void) {
  return pixel_format;
}

EMSCRIPTEN_KEEPALIVE const int16_t* fe_audio(void) {
  return audio;
}

EMSCRIPTEN_KEEPALIVE size_t fe_audio_count(void) {
  return audio_n;
}

EMSCRIPTEN_KEEPALIVE uint32_t fe_frames_run(void) {
  return frames_run;
}

EMSCRIPTEN_KEEPALIVE void* fe_memory(unsigned id) {
  return retro_get_memory_data(id);
}

EMSCRIPTEN_KEEPALIVE size_t fe_memory_size(unsigned id) {
  return retro_get_memory_size(id);
}

EMSCRIPTEN_KEEPALIVE size_t fe_serialize_size(void) {
  return retro_serialize_size();
}

EMSCRIPTEN_KEEPALIVE int fe_serialize(void* buf, size_t size) {
  return retro_serialize(buf, size);
}

EMSCRIPTEN_KEEPALIVE int fe_unserialize(const void* buf, size_t size) {
  return retro_unserialize(buf, size);
}

EMSCRIPTEN_KEEPALIVE double fe_fps(void) {
  struct retro_system_av_info av;
  retro_get_system_av_info(&av);
  return av.timing.fps;
}

EMSCRIPTEN_KEEPALIVE double fe_sample_rate(void) {
  struct retro_system_av_info av;
  retro_get_system_av_info(&av);
  return av.timing.sample_rate;
}
