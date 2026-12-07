/*
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

/**
 * ShellOskGesture:
 *
 * A gesture that drives the keys of the on-screen keyboard
 *
 * The keys are not picked: the gesture keeps its own grid of the keys of
 * every keyboard level, filled with [method@Shell.OskGesture.add_key], and
 * scales it to the size of its actor. A point that lands in a gap between
 * two keys, or in the empty space at the end of a row, presses the nearest
 * key of that row. A point outside the grid or on a disabled key cancels the
 * gesture.
 *
 * Moving the point off the pressed key cancels the press, lifting it
 * releases the key. A second point pressing a key releases the key that is
 * held down already, so that fast typing works. When a key is held down for
 * a while, [signal@Shell.OskGesture::long-press-begin] is emitted; if a
 * handler takes over the point, the gesture recognizes and reports the
 * actors the point moves onto with [signal@Shell.OskGesture::long-press-moved]
 * until it is lifted.
 *
 * Right after a press ends, the gesture is ready for the next one, even
 * while other points are still down.
 */

#include "config.h"

#include <math.h>

#include "shell-osk-gesture.h"

#define LONG_PRESS_TIMEOUT_MS 250

typedef struct
{
  ClutterActor *key;
  int start;
  int end;
  gboolean enabled;
  unsigned int serial;
} KeySpan;

typedef struct
{
  int n_rows;
  int n_cols;

  /* One GArray of KeySpans per row of the grid, sorted by start column */
  GPtrArray *rows;
} Level;

struct _ShellOskGesture
{
  ClutterGesture parent;

  GHashTable *levels;
  Level *current_level;
  unsigned int next_serial;

  ClutterActor *pressed_key;
  unsigned int pressed_point;
  gboolean in_long_press_drag;
  unsigned int long_press_timeout_id;
};

enum
{
  KEY_PRESSED,
  KEY_RELEASED,
  KEY_CANCELLED,
  LONG_PRESS_BEGIN,
  LONG_PRESS_MOVED,

  N_SIGNALS
};

static unsigned int signals[N_SIGNALS] = { 0, };

G_DEFINE_FINAL_TYPE (ShellOskGesture, shell_osk_gesture, CLUTTER_TYPE_GESTURE)

static void
key_span_clear (KeySpan *span)
{
  g_clear_object (&span->key);
}

static GArray *
row_new (void)
{
  GArray *row = g_array_new (FALSE, FALSE, sizeof (KeySpan));

  g_array_set_clear_func (row, (GDestroyNotify) key_span_clear);

  return row;
}

static Level *
level_new (void)
{
  Level *level = g_new0 (Level, 1);

  level->rows = g_ptr_array_new_with_free_func ((GDestroyNotify) g_array_unref);

  return level;
}

static void
level_free (Level *level)
{
  g_ptr_array_unref (level->rows);
  g_free (level);
}

static void
level_add_span (Level   *level,
                int      row_index,
                KeySpan *span)
{
  GArray *row;
  unsigned int i;

  while (level->rows->len <= (unsigned int) row_index)
    g_ptr_array_add (level->rows, row_new ());

  row = g_ptr_array_index (level->rows, row_index);

  for (i = 0; i < row->len; i++)
    {
      if (g_array_index (row, KeySpan, i).start > span->start)
        break;
    }

  g_array_insert_val (row, i, *span);
}

static gboolean
find_key (ShellOskGesture  *self,
          unsigned int      point,
          ClutterActor    **key_out,
          gboolean         *enabled_out)
{
  Level *level = self->current_level;
  ClutterActor *actor;
  graphene_point_t coords;
  float width, height;
  float col_pos;
  int row_index, col_index;
  KeySpan *hit = NULL, *prev = NULL, *next = NULL, *span = NULL;
  GArray *row;
  unsigned int i;

  if (!level || level->n_rows == 0 || level->n_cols == 0)
    return FALSE;

  actor = clutter_actor_meta_get_actor (CLUTTER_ACTOR_META (self));
  clutter_actor_get_size (actor, &width, &height);
  if (width <= 0 || height <= 0)
    return FALSE;

  clutter_gesture_get_point_coords (CLUTTER_GESTURE (self), point, &coords);

  row_index = (int) floorf (level->n_rows * (coords.y / height));
  col_pos = level->n_cols * (coords.x / width);
  col_index = (int) floorf (col_pos);

  if (row_index < 0 || row_index >= level->n_rows ||
      col_index < 0 || col_index >= level->n_cols)
    return FALSE;

  if ((unsigned int) row_index >= level->rows->len)
    return FALSE;

  row = g_ptr_array_index (level->rows, row_index);

  /* Where keys overlap, the key added last owns the overlapping part */
  for (i = 0; i < row->len; i++)
    {
      KeySpan *s = &g_array_index (row, KeySpan, i);

      if (s->start <= col_index && col_index < s->end)
        {
          if (!hit || s->serial > hit->serial)
            hit = s;
        }
      else if (s->end <= col_index)
        {
          if (!prev || s->end > prev->end ||
              (s->end == prev->end && s->serial > prev->serial))
            prev = s;
        }
      else
        {
          if (!next || s->start < next->start ||
              (s->start == next->start && s->serial > next->serial))
            next = s;
        }
    }

  if (hit)
    {
      span = hit;
    }
  else if (prev && next)
    {
      float distance_to_next = next->start - col_pos;
      float distance_to_prev = col_pos - prev->end;

      span = distance_to_next < distance_to_prev ? next : prev;
    }
  else
    {
      span = next ? next : prev;
    }

  if (!span)
    return FALSE;

  *key_out = span->key;
  *enabled_out = span->enabled;
  return TRUE;
}

static void
clear_press (ShellOskGesture *self)
{
  g_clear_handle_id (&self->long_press_timeout_id, g_source_remove);
  g_clear_object (&self->pressed_key);
  self->in_long_press_drag = FALSE;
}

static gboolean
is_active (ShellOskGesture *self)
{
  ClutterGestureState state = clutter_gesture_get_state (CLUTTER_GESTURE (self));

  return state == CLUTTER_GESTURE_STATE_POSSIBLE ||
         state == CLUTTER_GESTURE_STATE_RECOGNIZING;
}

static void
on_long_press_timeout (gpointer user_data)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (user_data);
  g_autoptr (ShellOskGesture) self_ref = g_object_ref (self);
  g_autoptr (ClutterActor) key = NULL;
  ClutterGesture *gesture = CLUTTER_GESTURE (self);
  const ClutterEvent *event;
  ClutterActor *stage;
  gboolean taken_over = FALSE;

  self->long_press_timeout_id = 0;

  key = g_object_ref (self->pressed_key);
  g_signal_emit (self, signals[LONG_PRESS_BEGIN], 0, key, &taken_over);

  /* A handler might also have cancelled the gesture */
  if (!taken_over || self->pressed_key != key)
    return;

  self->in_long_press_drag = TRUE;
  clutter_gesture_set_state (gesture, CLUTTER_GESTURE_STATE_RECOGNIZING);

  if (self->pressed_key != key)
    return;

  event = clutter_gesture_get_point_event (gesture, self->pressed_point);
  stage = clutter_actor_get_stage (clutter_actor_meta_get_actor (CLUTTER_ACTOR_META (self)));
  if (!event || !stage)
    return;

  g_signal_emit (self, signals[LONG_PRESS_MOVED], 0, key,
                 clutter_stage_get_event_actor (CLUTTER_STAGE (stage), event));
}

static gboolean
shell_osk_gesture_should_handle_sequence (ClutterGesture     *gesture,
                                          const ClutterEvent *sequence_begin_event)
{
  ClutterEventType event_type = clutter_event_type (sequence_begin_event);

  return event_type == CLUTTER_BUTTON_PRESS ||
         event_type == CLUTTER_TOUCH_BEGIN;
}

static void
shell_osk_gesture_point_began (ClutterGesture *gesture,
                               unsigned int    point)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (gesture);
  g_autoptr (ShellOskGesture) self_ref = g_object_ref (self);
  g_autoptr (ClutterActor) key = NULL;
  ClutterActor *found_key;
  gboolean enabled;

  if (!find_key (self, point, &found_key, &enabled) || !enabled)
    {
      clutter_gesture_set_state (gesture, CLUTTER_GESTURE_STATE_CANCELLED);
      return;
    }

  key = g_object_ref (found_key);

  /* Another point is holding down a key, release that one first */
  if (self->pressed_key)
    {
      g_autoptr (ClutterActor) released_key = g_steal_pointer (&self->pressed_key);

      clear_press (self);
      g_signal_emit (self, signals[KEY_RELEASED], 0, released_key);

      if (!is_active (self))
        return;
    }

  self->pressed_key = g_object_ref (key);
  self->pressed_point = point;

  g_assert (self->long_press_timeout_id == 0);
  self->long_press_timeout_id =
    g_timeout_add_once (LONG_PRESS_TIMEOUT_MS, on_long_press_timeout, self);
  g_source_set_name_by_id (self->long_press_timeout_id,
                           "[gnome-shell] OSK key long press");

  g_signal_emit (self, signals[KEY_PRESSED], 0, key);
}

static void
shell_osk_gesture_point_moved (ClutterGesture *gesture,
                               unsigned int    point)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (gesture);
  ClutterActor *key;
  gboolean enabled;

  if (!self->pressed_key || point != self->pressed_point)
    return;

  if (self->in_long_press_drag)
    return;

  if (!find_key (self, point, &key, &enabled) ||
      !enabled || key != self->pressed_key)
    clutter_gesture_set_state (gesture, CLUTTER_GESTURE_STATE_CANCELLED);
}

static void
shell_osk_gesture_point_ended (ClutterGesture *gesture,
                               unsigned int    point)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (gesture);

  if (!self->pressed_key || point != self->pressed_point)
    return;

  clutter_gesture_set_state (gesture, CLUTTER_GESTURE_STATE_COMPLETED);
}

static void
shell_osk_gesture_crossing_event (ClutterGesture    *gesture,
                                  unsigned int       point,
                                  ClutterEventType   type,
                                  uint32_t           time,
                                  ClutterEventFlags  flags,
                                  ClutterActor      *source_actor,
                                  ClutterActor      *related_actor)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (gesture);

  if (!self->pressed_key || point != self->pressed_point)
    return;

  if (type == CLUTTER_ENTER && self->in_long_press_drag)
    {
      g_signal_emit (self, signals[LONG_PRESS_MOVED], 0,
                     self->pressed_key, source_actor);
    }
}

static void
shell_osk_gesture_state_changed (ClutterGesture      *gesture,
                                 ClutterGestureState  old_state,
                                 ClutterGestureState  new_state)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (gesture);
  g_autoptr (ShellOskGesture) self_ref = NULL;
  g_autoptr (ClutterActor) key = NULL;

  if (new_state != CLUTTER_GESTURE_STATE_COMPLETED &&
      new_state != CLUTTER_GESTURE_STATE_CANCELLED)
    return;

  self_ref = g_object_ref (self);
  key = g_steal_pointer (&self->pressed_key);
  clear_press (self);

  if (key)
    {
      g_signal_emit (self,
                     signals[new_state == CLUTTER_GESTURE_STATE_COMPLETED
                             ? KEY_RELEASED : KEY_CANCELLED],
                     0, key);
    }

  /* Be ready for the next press right away, even while other points are
   * still down. As the state changes again from here, the end of this press
   * does not influence other gestures.
   */
  clutter_gesture_reset_state_machine (gesture);
}

static void
shell_osk_gesture_should_be_influenced_by (ClutterGesture *gesture,
                                           ClutterGesture *other_gesture,
                                           gboolean       *cancelled_on_recognizing,
                                           gboolean       *inhibited_until_cancelled,
                                           gboolean       *inhibited_until_recognize)
{
  /* Typing must never wait for another gesture */
  *inhibited_until_cancelled = FALSE;
  *inhibited_until_recognize = FALSE;
}

static void
shell_osk_gesture_dispose (GObject *object)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (object);

  clear_press (self);

  G_OBJECT_CLASS (shell_osk_gesture_parent_class)->dispose (object);
}

static void
shell_osk_gesture_finalize (GObject *object)
{
  ShellOskGesture *self = SHELL_OSK_GESTURE (object);

  g_hash_table_unref (self->levels);

  G_OBJECT_CLASS (shell_osk_gesture_parent_class)->finalize (object);
}

static void
shell_osk_gesture_init (ShellOskGesture *self)
{
  self->levels = g_hash_table_new_full (g_str_hash, g_str_equal,
                                        g_free, (GDestroyNotify) level_free);
}

static void
shell_osk_gesture_class_init (ShellOskGestureClass *klass)
{
  GObjectClass *object_class = G_OBJECT_CLASS (klass);
  ClutterGestureClass *gesture_class = CLUTTER_GESTURE_CLASS (klass);

  object_class->dispose = shell_osk_gesture_dispose;
  object_class->finalize = shell_osk_gesture_finalize;

  gesture_class->should_handle_sequence = shell_osk_gesture_should_handle_sequence;
  gesture_class->point_began = shell_osk_gesture_point_began;
  gesture_class->point_moved = shell_osk_gesture_point_moved;
  gesture_class->point_ended = shell_osk_gesture_point_ended;
  gesture_class->crossing_event = shell_osk_gesture_crossing_event;
  gesture_class->state_changed = shell_osk_gesture_state_changed;
  gesture_class->should_be_influenced_by = shell_osk_gesture_should_be_influenced_by;

  /**
   * ShellOskGesture::key-pressed:
   * @self: the #ShellOskGesture
   * @key: the key
   *
   * Emitted when a point presses @key.
   */
  signals[KEY_PRESSED] =
    g_signal_new ("key-pressed",
                  G_TYPE_FROM_CLASS (klass),
                  G_SIGNAL_RUN_LAST,
                  0, NULL, NULL, NULL,
                  G_TYPE_NONE, 1,
                  CLUTTER_TYPE_ACTOR);

  /**
   * ShellOskGesture::key-released:
   * @self: the #ShellOskGesture
   * @key: the key
   *
   * Emitted when the press of @key ends without being cancelled: the point
   * was lifted, or another point pressed a key.
   */
  signals[KEY_RELEASED] =
    g_signal_new ("key-released",
                  G_TYPE_FROM_CLASS (klass),
                  G_SIGNAL_RUN_LAST,
                  0, NULL, NULL, NULL,
                  G_TYPE_NONE, 1,
                  CLUTTER_TYPE_ACTOR);

  /**
   * ShellOskGesture::key-cancelled:
   * @self: the #ShellOskGesture
   * @key: the key
   *
   * Emitted when the press of @key is cancelled, for example because the
   * point moved off the key.
   */
  signals[KEY_CANCELLED] =
    g_signal_new ("key-cancelled",
                  G_TYPE_FROM_CLASS (klass),
                  G_SIGNAL_RUN_LAST,
                  0, NULL, NULL, NULL,
                  G_TYPE_NONE, 1,
                  CLUTTER_TYPE_ACTOR);

  /**
   * ShellOskGesture::long-press-begin:
   * @self: the #ShellOskGesture
   * @key: the key
   *
   * Emitted when @key has been held down for a while.
   *
   * Returns: %TRUE to take over the point, for example to let it choose
   *   from a popup of extended keys: the gesture then recognizes and emits
   *   [signal@Shell.OskGesture::long-press-moved] until the point is lifted
   */
  signals[LONG_PRESS_BEGIN] =
    g_signal_new ("long-press-begin",
                  G_TYPE_FROM_CLASS (klass),
                  G_SIGNAL_RUN_LAST,
                  0, g_signal_accumulator_true_handled, NULL, NULL,
                  G_TYPE_BOOLEAN, 1,
                  CLUTTER_TYPE_ACTOR);

  /**
   * ShellOskGesture::long-press-moved:
   * @self: the #ShellOskGesture
   * @key: the long-pressed key
   * @actor: the actor the point moved onto
   *
   * Emitted during a long press that was taken over, when the point moves
   * onto @actor, and once with the actor under the point when the long
   * press is taken over.
   */
  signals[LONG_PRESS_MOVED] =
    g_signal_new ("long-press-moved",
                  G_TYPE_FROM_CLASS (klass),
                  G_SIGNAL_RUN_LAST,
                  0, NULL, NULL, NULL,
                  G_TYPE_NONE, 2,
                  CLUTTER_TYPE_ACTOR,
                  CLUTTER_TYPE_ACTOR);
}

/**
 * shell_osk_gesture_set_current_level:
 * @self: a #ShellOskGesture
 * @level: the name of a keyboard level
 *
 * Makes @level the level that presses are looked up in and that
 * [method@Shell.OskGesture.add_key] adds keys to. A level that is not
 * known yet starts out without keys.
 */
void
shell_osk_gesture_set_current_level (ShellOskGesture *self,
                                     const char      *level)
{
  Level *data;

  g_return_if_fail (SHELL_IS_OSK_GESTURE (self));
  g_return_if_fail (level != NULL);

  data = g_hash_table_lookup (self->levels, level);
  if (!data)
    {
      data = level_new ();
      g_hash_table_insert (self->levels, g_strdup (level), data);
    }

  self->current_level = data;
}

/**
 * shell_osk_gesture_add_key:
 * @self: a #ShellOskGesture
 * @key: the key
 * @x: the first column of the grid covered by @key
 * @y: the first row of the grid covered by @key
 * @width: the number of columns covered by @key
 * @height: the number of rows covered by @key
 * @enabled: whether @key can be pressed
 *
 * Adds @key to the grid of the current level. The grid grows to hold all
 * keys of a level and is scaled to the size of the actor of the gesture.
 *
 * A point beginning on a key that is not @enabled, or moving onto one,
 * cancels the gesture.
 */
void
shell_osk_gesture_add_key (ShellOskGesture *self,
                           ClutterActor    *key,
                           int              x,
                           int              y,
                           int              width,
                           int              height,
                           gboolean         enabled)
{
  Level *level;
  int row;

  g_return_if_fail (SHELL_IS_OSK_GESTURE (self));
  g_return_if_fail (CLUTTER_IS_ACTOR (key));
  g_return_if_fail (self->current_level != NULL);
  g_return_if_fail (x >= 0 && y >= 0 && width >= 0 && height >= 0);

  if (width == 0 || height == 0)
    return;

  level = self->current_level;

  for (row = y; row < y + height; row++)
    {
      KeySpan span = {
        .key = g_object_ref (key),
        .start = x,
        .end = x + width,
        .enabled = enabled,
        .serial = self->next_serial,
      };

      level_add_span (level, row, &span);
    }

  self->next_serial++;
  level->n_rows = MAX (level->n_rows, y + height);
  level->n_cols = MAX (level->n_cols, x + width);
}
