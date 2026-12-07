51.2.mobile.8

 - gnome-shell no longer logs a warning that its interface needs an allocation when a monitor is plugged in or the screen size changes, which the previous version made likely (a follow-up to GNOME/gnome-shell!4449: the interface now relays out on a screen size change only when it still has the old size)

51.2.mobile.7

 - App folders opened before the screen changes size, as when docking or undocking a phone, no longer cut off their last row of apps, and on larger screens folders put more space between their apps again (this carries the reworked GNOME/gnome-shell!4495 and a fix in gnome-shell's toolkit for elements whose style changes while they are hidden)

51.2.mobile.6

 - A flashlight toggle in quick settings for phones with a torch or camera flash LED: gnome-settings-daemon handles the LED and turns it off by itself after 5 minutes (setting torch-timeout), the toggle turns it on at its last brightness, and a slider sets the brightness of LEDs that have more levels than on and off

51.2.mobile.5

 - On the lock screen, the password field shows again after switching from the PIN keypad to the on-screen keyboard, and the Calls window that the emergency button brings up is shown where it belongs instead of shifted by half the screen towards the bottom right

51.2.mobile.4

 - The login screen shows the password field again, so a hardware keyboard types into it and the on-screen keyboard comes up (upstream changed the order in which the login prompt sets up its question and entry, which left our entry hidden; this carries the upstream fix from GNOME/gnome-shell!4573). Unlocking also no longer logs an error when the lock screen is dismissed twice while it still shows a message

51.2.mobile.3

 - gnome-settings-daemon's test suite no longer gets killed at random after its tests passed (tests only, no change in behaviour); the previous version reached only gnome-settings-daemon, so its changes ship with this one

51.2.mobile.2

 - gnome-shell no longer logs a critical when a search reaches a remote search provider right after the providers were reloaded, as when apps get installed or removed during a search (the providers now wait for their D-Bus proxy)
 - gnome-settings-daemon's daemons no longer log a critical when gnome-session stops them and they also get SIGTERM, as at the end of a session

51.2.mobile.1

 - gnome-shell no longer logs errors when it shuts down while a search provider has not answered yet (the search results now cancel their provider searches when they are destroyed)

51.2.mobile.0

 - Rebased on top of mutter 51.2 and gnome-shell 51.2; gnome-settings-daemon stays on 51.1, which has no 51.2 release yet
 - The power button locks the phone again: a press locks the screen and turns the display off, also while the lock screen is already shown, and a press while the display is off turns it back on. Before, a press only turned the display off, and any touch or key press brought the session back without asking for the PIN
 - When the session goes idle while the lock screen is up but the screen not yet locked, the screen locks again
 - Notifications tapped on the lock screen, and their action buttons, ask for the PIN first and open once the phone is unlocked
 - The status icons in the quick settings sheet are no longer stretched vertically
 - On a phone in portrait, the date menu shows the notifications below the calendar instead of cutting the notification list off
 - The calendar no longer logs errors when its event source shuts down while it is still connecting

51.1.mobile.23

 - Closing an app on a phone no longer makes gnome-shell abort: mutter's workspace signals report windows joining and leaving a workspace again, and the shell removes an app's workspace only once its window has really left it (mutter-mobile!9 and gnome-shell-mobile!25 by Stanislav Zaikin)
 - A quick swipe up on a window preview closes the window again instead of starting a drag (gnome-shell-mobile!26 by Stanislav Zaikin), and closing an app this way while one of its popup menus is open no longer crashes (gnome-shell-mobile!14 by Cédric Bellegarde)
 - The on-screen keyboard no longer keeps gnome-shell busy, draining the battery, when a new window has no window actor (gnome-shell-mobile!19 by Cédric Bellegarde)
 - Signals that arrive while gnome-shell shuts down no longer reach destroyed actors (GNOME/gnome-shell!4491, now with Mitar's fix of the shutdown order)
 - Menus and other box pointers place themselves against their source actor the way upstream does again: verdre's change to read the actor's possibly outdated allocation (GNOME/gnome-shell!4492) is out of the stack after upstream review
 - The COPR packages of the GNOME 51 stack are built from the mobile-51 branch, so mobile can move on to GNOME 52

51.1.mobile.22

 - mutter's CI passes its code style check again: the commits that touch code fix its style there, and the check now sees whole functions across goto labels. Formatting only; no change in behaviour

51.1.mobile.21

 - mutter's pointer barrier tests release the barriers they create, so mutter's CI passes its leak check again. Tests only; no change in behaviour

51.1.mobile.20

 - The packages build again: gnome-settings-daemon's package includes gsd-power, which the stack uses again for power management, and gnome-shell's includes the mobile session's GSettings overrides. Packaging only; 51.1.mobile.19 never got built

51.1.mobile.19

 - The stack now sits on upstream's gnome-51 stable branches, which branched off when upstream main moved on to GNOME 52. mutter's base is unchanged; gnome-shell's leaves out main's "inputMethod: Pass microsecond timestamps to forward_key()" until gnome-51 has it. The stack moves back onto main with the first 52 alpha

51.1.mobile.18

 - Dialogs on phones keep their size as long as they fit the screen; only dialogs that don't fit get maximized, so that GTK 3 dialogs larger than the screen still fit. gnome-shell decides this now, instead of mutter allowing modal dialogs to maximize (mutter!5412, dropped), which made every resizable modal dialog full screen
 - Two errors in the phone layout are fixed: a dialog that opens while its app is still starting up no longer throws, and the hidden dash no longer fails halfway through updating its icons

51.1.mobile.17

 - The phone lock screen's Calls overlay is built on the screen shield's new support for windows on the lock screen (an upstream change prepared for an MR): windows of Calls that open while locked go into mutter's overlay window group and get the focus, and the lock screen slides over to them as before. The emergency button now also brings over a call that was running before the screen got locked, windows go back before the lock screen slides away, and the next lock starts on the lock screen dialog again
 - Leftover commented-out code, debug comments and stale FIXMEs are gone from the stack; no change in behavior
 - Rebased onto current upstream main: mutter no longer crashes on touch events without a focus surface, and gnome-shell passes microsecond timestamps when the input method forwards keys
 - mutter no longer lays out the contents of a window that moved to another group at an infinite size, which a clone of it in the overview could make it do, logging criticals in every frame; gnome-shell no longer logs criticals when it shuts down with the app grid focused (upstream fixes prepared for MRs)

51.1.mobile.16

 - No more GJS "Falling back to slow path" warnings from the lock screen, tray icons and the brightness effect: the lock screen reads the user's password mode with its getter (AccountsService declares the property with the wrong type; a fix is prepared for accountsservice), tray icons have a signed pid property like their getter, and mutter names the accessors of the brightness-contrast effect's color properties (upstream fixes prepared for MRs)

51.1.mobile.15

 - gnome-shell copes with running outside a login session, as in headless tests: the screen shield and the end session dialog no longer throw when logind has no session for the shell; no change in a normal session (an upstream fix prepared for an MR)

51.1.mobile.14

 - Modifier keys no longer get lost or stuck in apps when the keyboard state reaches mutter's main thread after the key event (more likely on a busy phone); mutter now also sends the modifiers from the key state event that follows the key (an upstream fix prepared for an MR)
 - The lock screen no longer logs St criticals on the first lock: the auth prompt doesn't animate or measure its message while it is not shown yet

51.1.mobile.13

 - The Calls window on the lock screen goes into mutter's new overlay window group, whose windows keep getting input while the lock screen holds its grab; the stack no longer forwards all events to apps while grabbed, and no longer moves mutter's internal surface container around (an upstream mutter series prepared for an MR, with the gnome-shell side in the lock screen branch)

51.1.mobile.12

 - IBus gets key events again, for apps and for the shell's own text fields: the stack no longer turns IBus key filtering off, a workaround for an on-screen keyboard problem that was never recorded and does not show up in testing

51.1.mobile.11

 - mutter's fix for the on-screen keyboard staying up after an app loses the text input focus has a test now, with a text-input-v3 test client and a test input method; no change in behavior (an upstream fix prepared for an MR)

51.1.mobile.10

 - Pointer barriers let diagonal motion pass in the direction they allow: the hot corner's barriers and the one at the end of the top bar stopped any motion with a component along them, so a pointer warped away from the hot corner, as at the start of a keyboard window move, ended up on a screen edge (an upstream fix prepared for an MR)

51.1.mobile.9

 - mutter no longer crashes when a window move or resize is started without a sprite, which its API allows (an extension or a script passing null); the pointer drives the grab then, as it already does for the keyboard shortcuts (an upstream fix prepared for an MR)

51.1.mobile.8

 - The on-screen keyboard relies on mutter's input panel group to keep working while an app's popup or a window move holds a grab; the stack's own keyboard routing for those grabs is gone, and with it the virtual function it added to ClutterActor
 - Touch updates are merged per frame again, as upstream does, which saves work on every frame; the pan gesture velocity no longer counts the motion before its time window, so flicks come out the same at any touch sampling rate (an upstream fix prepared for an MR)

51.1.mobile.7

 - The phone layout follows the layout size class: the shell's phone code checks for the extra small class, which needs a handheld device (touch mode, or a "handset" or "tablet" chassis), and the stylesheets select on #uiGroup.xsmall; the separate is-phone property (gnome-shell!2303) is gone, and the Looking Glass flag that inverted it now inverts the phone size class
 - The overview rebuilds its workspace views when monitors change, and the workspace thumbnails learn the new primary monitor before they are rebuilt, so plugging in or removing a monitor no longer leaves views of monitors that are gone
 - Three upstream fixes prepared for MRs: the overview search no longer touches its disposed entry at shutdown, the workspace thumbnails no longer ask for the work area of a monitor that is gone, and a dead guard in the work area tracking of the workspace layout works again

51.1.mobile.6

 - The on-screen keyboard's key gesture is implemented in C now, so mutter no longer has to expose the API for implementing Clutter gestures to JavaScript
 - The shell exposes the size class of the primary monitor as a property; the extra small class, which gives the shell its phone styling, only applies to handheld devices now (in touch mode, or with a "handset" or "tablet" chassis)
 - mutter carries four more fixes prepared for upstream: Wayland windows apply their constraints again when the app changes its size limits, touch input keeps its crossing events consistent and ends cleanly when the touched actors go away, windows that open maximized or minimized are placed once they are restored, and the on-screen keyboard closes when an app loses the text input focus
 - Retired the downstream branches that these fixes and upstream API replace (window placement, OSK focus, the workspace window list)

51.1.mobile.5

 - Power management is upstream's again: gsd-power runs on the phone (battery warnings, idle policy, keyboard backlight, ScreenSaver signals are back), the shell's own power manager and its auto-brightness are retired, gsd-media-keys gains a toggle-blank power button action and the mobile session sets it through a GSettings override
 - The lock screen is ported onto the upstream screenShield: the unlock prompt closes when the display turns off (monitor manager power-save mode), and the shield is created the way upstream does it again
 - Unmapped Wayland windows no longer reach the shell: mutter carries the unmapped-windows series (the window lists, the workspace and display window signals and the new MetaCompositor::window-added/removed only cover mapped windows) and the shell tracks windows through it; the !3214 ports and the stack's own filters are retired
 - The mobile session override also disables attach-modal-dialogs in place of the mutter prefs patch; the packaging requires ModemManager-glib for the WWAN indicator

51.1.mobile.4

 - Rewrote the commit messages of the whole stack: every commit now states what it changes and why
 - Fixed the consistency of several branches on their own (folded fixups, moved hunks, guards)
 - Fixed bugs found on the way: a leaked window clone in the closing animation, a stray debug log line, a dead argument in the app grid drag and drop, an inverted counter in mutter's gesture inhibition API

51.1.mobile.3

 - The version bump is now the last commit of the mobile branches of mutter, gnome-shell and gnome-settings-daemon

51.1.mobile.2

 - The shutdown race fix for the app grid and the search results is now part of gnome-shell!4491

51.1.mobile.1

 - Rebased on top of upstream mutter and gnome-shell main (2026-10-20)
 - Fixed a crash on the second pull-down of the top panel
 - Fixed the password field on the login screen being invisible
 - Fixed a shutdown race in the app grid and the search results
 - The changes on their way upstream now come first in the branch and every commit states where it belongs (CARRY:)

51.1.mobile.0

 - Rebased on top of mutter 51.1 and gnome-shell 51.1

48.mobile.1

 - Rebased on top of mutter 48.3 and gnome-shell 48.2

48.mobile.0

 - Rebased on GNOME 48
 - Newly opened windows are now put on the next workspace, instead of the last one
 - Popups are now shifted up while the OSK is visible
 - Popups no longer grab input from the compositor, so overview can be opened while popups are open now
 - Added mobile OSK layouts for digits, phone, and number input hints
 - Removed the MPRIS seeking buttons in the quicksettings music indicator again

46-mobile.1

 - Added text shadow to texts in the overview
 - Improved desktop-mode style of the overview
 - Added back the patch for utilization clamping that was forgotten in .0
 - Removed the "ѕ" letter from Serbian keyboard layout
 - Improved the Persian keyboard layout ([Sohrab Behdani] https://gitlab.gnome.org/verdre/gnome-shell-mobile/-/merge_requests/5)
 - Fixed stretched wallpaper in the overview when rotating the screen
 - Stopped showing auto-suspend notification for chassis type "handset" and "tablet"
 - Layout-switcher key in the OSK is now hidden when there's only a single layout
 - Patches to run Aliendalvik are now included
 - Fixed inhibiting of initial (un-dimming) event while the screen is dimmed
 - Slightly adjusted curves for perceived brightness
 - Added Packit config for auto-building RPMs from Fedora COPR ([Christian Glombek] https://gitlab.gnome.org/verdre/gnome-shell-mobile/-/merge_requests/4)
 - Switched to using the default OSK layout on phone for EMAIL and URL input purpose
 - Stopped claiming the accelerometer sensor while it's not needed (eg. when screen is off or rotation is locked)

46-mobile-0

 - Initial release
