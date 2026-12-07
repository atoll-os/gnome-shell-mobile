/*
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <clutter/clutter.h>

G_BEGIN_DECLS

#define SHELL_TYPE_OSK_GESTURE (shell_osk_gesture_get_type ())
G_DECLARE_FINAL_TYPE (ShellOskGesture, shell_osk_gesture,
                      SHELL, OSK_GESTURE, ClutterGesture)

void shell_osk_gesture_set_current_level (ShellOskGesture *self,
                                          const char      *level);

void shell_osk_gesture_add_key (ShellOskGesture *self,
                                ClutterActor    *key,
                                int              x,
                                int              y,
                                int              width,
                                int              height,
                                gboolean         enabled);

G_END_DECLS
