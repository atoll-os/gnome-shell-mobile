import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that a calendar event source destroyed while its D-Bus
// proxy initializes, as the date menu does when the session mode changes,
// doesn't use the disposed proxy once the initialization finishes.

/**
 * run:
 */
export async function run() {
    await Scripting.waitLeisure();

    for (let i = 0; i < 5; i++) {
        const source = new Calendar.DBusEventSource();
        source.requestRange(new Date(2026, 10, 1), new Date(2026, 11, 1));
        source.destroy();
    }

    // Long enough for the initializations to finish
    await Scripting.sleep(3000);
}
