/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */
/*
 * Tells systemd that the main loop still runs, so that it can end a shell that
 * hangs for good (sd_notify(3), WATCHDOG=1).
 *
 * The shell sets the limit itself, with WATCHDOG_USEC, from its environment:
 *
 *   GNOME_SHELL_WATCHDOG_SEC        the limit; unset or 0: no watchdog
 *   GNOME_SHELL_WATCHDOG_CALL_SEC   the limit during a phone call; unset or 0:
 *                                   the same
 *   GNOME_SHELL_WATCHDOG_DELAY_SEC  start to watch only after this time
 *
 * With WatchdogSec= in the unit instead, systemd would also end every shell
 * that never heard of the watchdog. systemd counts in CLOCK_MONOTONIC, as
 * GLib's timeouts do: the time in suspend counts for neither. The time that
 * systemd keeps the user's processes frozen around it does count, and once
 * thawed, systemd looks at the limit before the shell can say anything. Hence
 * SLEEP_LIMIT_SEC.
 */

#include "config.h"

#include <errno.h>
#include <stddef.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#include <glib.h>

#include "shell-util.h"
#include "shell-watchdog-private.h"

/* A sign of life five times per limit: the shell is ended after it stood still
 * for between four fifths of the limit and all of it. */
#define BEATS_PER_LIMIT 5

/* A limit that short would end shells that are only busy */
#define MIN_LIMIT_SEC 10

/* From before the system sleeps until the shell heard that it woke up. Not
 * without a limit: a shell can hang right then, too. */
#define SLEEP_LIMIT_SEC 600

static struct
{
  char *socket;
  unsigned int limit;
  unsigned int call_limit;
  gboolean in_call;
  gboolean sleeping;
  gboolean running;
  unsigned int beat_id;
  unsigned int interval;
  int64_t last_beat;
} watchdog;

static unsigned int
take_env_seconds (const char *name)
{
  const char *value = g_getenv (name);
  guint64 seconds = 0;

  if (value && *value &&
      !g_ascii_string_to_unsigned (value, 10, 0, 86400, &seconds, NULL))
    g_warning ("%s: not a number of seconds: %s", name, value);

  /* Not for the apps the shell starts */
  g_unsetenv (name);

  return seconds;
}

/* sd_notify() would need NOTIFY_SOCKET in the environment, where every process
 * the shell starts would find it. Never blocks: a lost message is made up for
 * by the next. */
static gboolean
send_state (const char *state)
{
  struct sockaddr_un address = { .sun_family = AF_UNIX };
  size_t length = strlen (watchdog.socket);
  gboolean sent;
  int fd;

  memcpy (address.sun_path, watchdog.socket, length);
  if (address.sun_path[0] == '@')
    address.sun_path[0] = '\0';

  fd = socket (AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0);
  if (fd < 0)
    return FALSE;

  sent = sendto (fd, state, strlen (state), MSG_NOSIGNAL | MSG_DONTWAIT,
                 (struct sockaddr *) &address,
                 offsetof (struct sockaddr_un, sun_path) + length) >= 0;
  if (!sent)
    g_debug ("Watchdog: %s", g_strerror (errno));

  close (fd);
  return sent;
}

static gboolean
beat (gpointer user_data G_GNUC_UNUSED)
{
  int64_t now = g_get_monotonic_time ();
  int64_t late = (now - watchdog.last_beat) / G_USEC_PER_SEC - watchdog.interval;

  /* So that the journal shows how near to the limit a phone gets */
  if (late >= 3)
    g_message ("Watchdog: the main loop was held up for about %" G_GINT64_FORMAT " s", late);

  watchdog.last_beat = now;
  send_state ("WATCHDOG=1");

  return G_SOURCE_CONTINUE;
}

static void
apply_limit (void)
{
  g_autofree char *state = NULL;
  unsigned int limit = watchdog.limit;

  if (watchdog.in_call && watchdog.call_limit)
    limit = MIN (watchdog.call_limit, limit);

  watchdog.interval = limit / BEATS_PER_LIMIT;

  if (watchdog.sleeping)
    limit = MAX (limit, SLEEP_LIMIT_SEC);

  /* The new limit counts from now on */
  state = g_strdup_printf ("WATCHDOG_USEC=%" G_GUINT64_FORMAT "\nWATCHDOG=1",
                           (guint64) limit * G_USEC_PER_SEC);
  if (!send_state (state))
    g_warning ("Watchdog: systemd does not take the limit");

  g_clear_handle_id (&watchdog.beat_id, g_source_remove);
  watchdog.last_beat = g_get_monotonic_time ();
  watchdog.beat_id = g_timeout_add_seconds (watchdog.interval, beat, NULL);
  g_source_set_name_by_id (watchdog.beat_id, "[gnome-shell] watchdog");
}

static gboolean
start (gpointer user_data G_GNUC_UNUSED)
{
  watchdog.running = TRUE;
  apply_limit ();
  g_message ("Watchdog: a shell that hangs for %u s is ended, for %u s during a call",
             watchdog.limit,
             watchdog.call_limit ? MIN (watchdog.call_limit, watchdog.limit)
                                 : watchdog.limit);

  return G_SOURCE_REMOVE;
}

/*
 * _shell_watchdog_init:
 *
 * Reads the settings. To be called while NOTIFY_SOCKET is still set.
 */
void
_shell_watchdog_init (void)
{
  const char *socket_path = g_getenv ("NOTIFY_SOCKET");
  unsigned int limit = take_env_seconds ("GNOME_SHELL_WATCHDOG_SEC");
  unsigned int call_limit = take_env_seconds ("GNOME_SHELL_WATCHDOG_CALL_SEC");
  unsigned int delay = take_env_seconds ("GNOME_SHELL_WATCHDOG_DELAY_SEC");

  if (!limit || !socket_path || watchdog.socket)
    return;

  if ((socket_path[0] != '/' && socket_path[0] != '@') ||
      strlen (socket_path) >= sizeof (((struct sockaddr_un *) NULL)->sun_path))
    {
      g_warning ("Watchdog: cannot use NOTIFY_SOCKET %s", socket_path);
      return;
    }

  watchdog.socket = g_strdup (socket_path);
  watchdog.limit = MAX (limit, MIN_LIMIT_SEC);
  watchdog.call_limit = call_limit ? MAX (call_limit, MIN_LIMIT_SEC) : 0;

  if (delay)
    g_message ("Watchdog: starts in %u s", delay);
  g_timeout_add_seconds (delay, start, NULL);
}

/**
 * shell_util_set_watchdog_in_call:
 * @in_call: whether there is a phone call
 *
 * During a phone call a shell that hangs is ended sooner, as nobody can hang up
 * without it.
 */
void
shell_util_set_watchdog_in_call (gboolean in_call)
{
  if (watchdog.in_call == !!in_call)
    return;

  watchdog.in_call = !!in_call;

  if (watchdog.running && watchdog.call_limit)
    apply_limit ();
}

/**
 * shell_util_set_watchdog_sleeping:
 * @sleeping: whether the system is about to sleep, or woke up
 *
 * The shell is frozen around a suspend and cannot give a sign of life, so the
 * limit is a long one until the system is awake again.
 */
void
shell_util_set_watchdog_sleeping (gboolean sleeping)
{
  if (watchdog.sleeping == !!sleeping)
    return;

  watchdog.sleeping = !!sleeping;

  if (watchdog.running)
    apply_limit ();
}
