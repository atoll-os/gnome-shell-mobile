# Atoll's patches to GNOME Shell Mobile

`atoll-51` is upstream's [gnome-shell-mobile](https://gitlab.gnome.org/World/MobileShell/gnome-shell-mobile)
tag `51.2.mobile.8` plus the commits below, rebased onto every upstream tag. Atoll builds it as
`atoll-mobile-shell` ([atoll/mobile-shell](https://github.com/JumpLink/atoll/tree/main/atoll/mobile-shell)).
Every commit is written to go upstream; offering one there is done by hand, not by an agent.

| Commit | From | State |
| --- | --- | --- |
| blur-effect: Blur at a quarter of the resolution at least | VibeOS `patches/gnome-shell` 0002 | carried |
| keyboard: Keep a window moved for the OSK above it | VibeOS 0003 | carried |
| layout: Let an extension keep the stage hidden at startup | VibeOS 0004 | carried |
| screenShield: Connect the power save handler only where mutter exports the mode | VibeOS 0005 | carried |
| layout: Never show the stage of a locked startup on a timeout | VibeOS 0006 | carried |
| brightnessManager: Save the brightness of a monitor without EDID | VibeOS 0007 | carried |
| workspacesView: Connect monitors-changed before building the views | VibeOS 0008 | carried |
| screenshot: Clear the offscreen before painting the stage | VibeOS 0009 | carried |
| overviewControls: Lay out the controls before a gesture reads their boxes | VibeOS 0010 | carried |
| panel: Don't let the window drag cancel the pull-down | Atoll | carried |
| unlockDialog: Submit a PIN at its own length | Atoll | carried |
| layout: End a held startup in the overview | Atoll | carried |
| keyring: Cancel a prompt that asks after the prompter is off | Atoll | carried |
| authPrompt: Stop the PIN dots' loading animation when they are destroyed | Atoll | carried |
| keyboard: Add a dictation key | Atoll | carried |
| misc: Add a speech recognizer client | Atoll | carried |
| messageList: Hide what the stacked messages' top covers | Atoll | carried |
| authPrompt: Keep the open question's request when clearing | Atoll | carried |
| screenShield: Wait for the lock delay on suspend too | Atoll | carried |
| calendar: Let the lock screen's swipe up begin on the notifications | Atoll | carried |
| sessionMode: Keep the extensions of the locked mode | Atoll | carried |
| windowManager: Leave the overview for a new window | Atoll | carried |
| unlockDialog: Give the password entry a layout of its own | Atoll | carried |
| keyboard: Keep a window over the keyboard tiled | Atoll | carried |
| speechRecognizer: Do not restart an idle provider | Atoll | carried |
| speechRecognizer: Read again when models change on disk | Atoll | carried |
| unlockDialog: Call emergency numbers without opening Calls | Atoll | carried |
| screenShield: Show only the call window, and only during a call | Atoll | carried; needs Atoll's Calls, whose call window has an app id of its own |
| watchdog: Tell systemd that the main loop runs | Atoll | carried |
| screenShield: End a hanging shell sooner during a call | Atoll | carried; needs `PhoneCalls` of the commit above |
| screenShield: Show what rings on the lock screen | Atoll | carried; needs Atoll's Clocks, whose window for what rings has an app id of its own |
| keyboard: Send held modifiers with keyval keys too | Atoll | carried |
| osk-layouts: Add an Esc key to the terminal row | Atoll | carried |
| osk-layouts: Give the terminal row the height of the others | Atoll | carried |
| osk-layouts: Put / - \| ~ on a long press in terminals | Atoll | carried |
| tests: Check the terminal layout's keys | Atoll | carried |
| keyboard: Keep a fullscreen cursor in sight | Atoll | carried |
| tests: Check a fullscreen window over the keyboard | Atoll | carried |
| keyboard: Move windows with the keyboard | Atoll | carried |
| tests: Check that windows follow the keyboard | Atoll | carried |
| keyboard: Cope with clients that do not fit | Atoll | carried |
| tests: Check the keyboard with unruly clients | Atoll | carried |
| calendar: Leave sideways swipes to the lock screen | Atoll | carried |
| authPrompt: Do not animate the PIN dots while they are destroyed | Atoll | carried |
| overview: Grab input for the sideways swipe | Atoll | carried |
| workspace: Fill a card its window does not | Atoll | carried |
| keyboard: Leave the window for the overview | Atoll | carried |
| tests: Check the keyboard with the overview | Atoll | carried |
| keyboard: Leave cursor handles at their cursor | Atoll | carried |
| keyboard: Move popovers fully above the keys | Atoll | carried |
| tests: Check popups over the keyboard | Atoll | carried |
| keyboard: Let popups open above the keys | Atoll | carried |
| tests: Check a bubble right above the keys | Atoll | carried |
| keyboard: Move dialogs only as far as their field needs | Atoll | carried |
| tests: Check dialogs over the keyboard | Atoll | carried |
| tests: Pull at the keyboard from above it at a phone's size | Atoll | carried |
| swipeTracker: Let a swipe that comes back end there | Atoll | carried |
| tests: Check the overview at a phone's size | Atoll | carried |
| osk-layouts: Widen the phones' space bar | Atoll | carried |
| keyboard: Put the language menu on the space bar | Atoll | carried |
| tests: Check the space bar on a phone | Atoll | carried |
| keyboard: Offer dictation again | Atoll | carried |
| keyboard: Move dictation to the suggestions | Atoll | carried |
| tests: Check where dictation is offered | Atoll | carried |
| keyboard: Move the cursor from the space bar | Atoll | carried |
| tests: Check the cursor from the space bar | Atoll | carried |
| st/entry: Keep the text and hint actors as long as the entry | Atoll | carried |
| status/system: Show a charger that is too weak | Atoll | carried |
| tests: Check the battery icon with a charger | Atoll | carried |
| keyboard: Stay closed when closed under a finger | Atoll | carried |
| tests: Check closing the keyboard under a finger | Atoll | carried |
| layout: Give the home bar's strip the color of the app | Atoll | carried |
| tests: Check the color of the home bar's strip | Atoll | carried |
| layout: Read the strip's color from the window | Atoll | carried |
| tests: Check the strip's color after animations | Atoll | carried |
| panel: Keep the clock off the indicators | Atoll | carried |
| tests: Check the top bar of a narrow screen | Atoll | carried |
| scripting: Do not block while the test helper exits | Atoll | carried |
| layout: Let go of a closed window | Atoll | carried |
| keyboard: Fit the labels on the keys | Atoll | carried |
| tests: Check the keyboard's labels with large text | Atoll | carried |
| keyboard: Leave room beside every label | Atoll | carried |
| tests: Open the keyboard after the overview is gone | Atoll | carried |
| tests: Allow a pixel for the size of the letters | Atoll | carried |
| overviewControls: Start in the hidden state | Atoll | carried |
| overview: Let the lock screen's windows stay | Atoll | carried |
| tests: Check the overview after an unlock | Atoll | carried |
| tests: Let windowOpensFromOverview fail | Atoll | carried |
| keyboard: Fit the labels as it opens | Atoll | carried |
| unlockDialog: Keep the prompt on the screen | Atoll | carried |
| unlockDialog: Translate the emergency button | Atoll | carried |
| screenShield: Lock before waking up the screen | Atoll | carried |
| screenShield: Wait for input after a suspend | Atoll | carried |
| messageList: Stop an alarm on the lock screen | Atoll | carried |
| screenShield: Keep the dialog off the windows | Atoll | carried |
| layout: Keep off the camera hole | Atoll | carried |
| tests: Check the camera hole and the notch | Atoll | carried |
| messageTray: Keep off the camera hole | Atoll | carried |
| panel: Put the indicators around a camera hole | Atoll | carried |
| unlockDialog: Light the screen for an app with an older notification | Atoll | carried |
| modemManager: Survive a modem that is gone | Atoll | carried |
| iconGrid: Give titles the whole column on phones | Atoll | carried |
| tests: Check the titles in the app grid | Atoll | carried |
| search: Give app results the whole width on phones | Atoll | carried |

Dropped: VibeOS 0001 (keyboard: stop waiting for the actor of a window that is gone). Upstream's
`FocusTracker` now gives up on a window without an actor at the first idle (`SOURCE_REMOVE`), so
the endless wait the patch fixed no longer exists.
