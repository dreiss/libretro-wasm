/* Minimal libretro frontend for running one core
 * as a standalone WebAssembly module (no RetroArch, no DOM).
 * Linked together with a core by cores/<name>/build.sh.
 * JavaScript calls the fe_* functions below;
 * see frontend/libretro-core.js for a wrapper.
 *
 * One fe_run() is exactly one retro_run().
 * Input is a RetroPad joypad on each of ports 0 and 1 (controllers 1 and 2),
 * each given as a bit mask of RETRO_DEVICE_ID_JOYPAD_* ids.
 * Every core option keeps its default:
 * the frontend reports the default each option declares.
 */
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "libretro.h"
#include <emscripten/emscripten.h>

#define PORTS 2
static uint16_t buttons[PORTS]; /* per port: RetroPad bits, RETRO_DEVICE_ID_JOYPAD_* */
static const void* frame;       /* last frame passed to video refresh */
static unsigned frame_w, frame_h;
static size_t frame_pitch;
static uint32_t frames_run;
static enum retro_pixel_format pixel_format = RETRO_PIXEL_FORMAT_0RGB1555;
#define AUDIO_MAX (2 * 8192) /* int16 values (stereo pairs) kept per frame */
static int16_t audio[AUDIO_MAX];
static size_t audio_n; /* int16 values in audio[] from the last frame */

/* Core options and their default values.
 * Cores declare their options with RETRO_ENVIRONMENT_SET_VARIABLES
 * when the frontend doesn't answer GET_CORE_OPTIONS_VERSION. */
#define OPTIONS_MAX 1024

struct option {
  char* key;
  char* value;
};

static struct option options[OPTIONS_MAX];
static size_t options_n;

/* Each variable's value is "Description; default|other|...". */
static void set_variables(const struct retro_variable* v) {
  for (size_t i = 0; i < options_n; i++) {
    free(options[i].key);
    free(options[i].value);
  }
  options_n = 0;
  for (; v && v->key && options_n < OPTIONS_MAX; v++) {
    const char* d = v->value ? strstr(v->value, "; ") : NULL;
    if (!d) {
      continue;
    }
    d += 2;
    char *key = strdup(v->key), *value = strndup(d, strcspn(d, "|"));
    if (!key || !value) {
      free(key);
      free(value);
      continue;
    }
    options[options_n].key = key;
    options[options_n].value = value;
    options_n++;
  }
}

static const char* get_variable(const char* key) {
  for (size_t i = 0; i < options_n; i++) {
    if (!strcmp(options[i].key, key)) {
      return options[i].value;
    }
  }
  return NULL;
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
    v->value = get_variable(v->key);
    return v->value != NULL;
  }
  case RETRO_ENVIRONMENT_GET_GAME_INFO_EXT:
    if (!loading) {
      return false;
    }
    *(const struct retro_game_info_ext**)data = &game_ext;
    return true;
  case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
    *(bool*)data = false;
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
  if (port >= PORTS || device != RETRO_DEVICE_JOYPAD) {
    return 0;
  }
  if (id == RETRO_DEVICE_ID_JOYPAD_MASK) {
    return (int16_t)buttons[port];
  }
  return (int16_t)((buttons[port] >> id) & 1);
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
  for (unsigned port = 0; port < PORTS; port++) {
    retro_set_controller_port_device(port, RETRO_DEVICE_JOYPAD);
  }
  return 1;
}

/* Runs one frame with `b1` held on controller 1 and `b2` on controller 2. */
EMSCRIPTEN_KEEPALIVE void fe_run(unsigned b1, unsigned b2) {
  buttons[0] = (uint16_t)b1;
  buttons[1] = (uint16_t)b2;
  audio_n = 0;
  retro_run();
  frames_run++;
}

EMSCRIPTEN_KEEPALIVE void fe_reset(void) {
  retro_reset();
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
