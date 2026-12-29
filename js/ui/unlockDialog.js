import AccountsService from 'gi://AccountsService';
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gdm from 'gi://Gdm';
import Gio from 'gi://Gio';
import GnomeDesktop from 'gi://GnomeDesktop';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from './background.js';
import * as Calendar from './calendar.js';
import {EmergencyCallDialog} from './emergencyCallDialog.js';
import * as Layout from './layout.js';
import * as Main from './main.js';
import {SizeClass} from './layout.js';
import * as SwipeTracker from './swipeTracker.js';
import {formatDateWithCFormatString} from '../misc/dateUtils.js';
import {wiggle} from '../misc/animationUtils.js';
import * as ScreenLockSecret from '../misc/screenLockSecret.js';
import * as AuthMenuButton from '../gdm/authMenuButton.js';
import * as AuthPrompt from '../gdm/authPrompt.js';
import {AuthPromptStatus} from '../gdm/authPrompt.js';

const PRIMARY_UNLOCK_METHOD_SECTION_NAME = _('Unlock Options');

// The timeout before going back automatically to the lock screen (in seconds)
const IDLE_TIMEOUT = 2 * 60;

// The timeout before showing the unlock hint (in seconds)
const HINT_TIMEOUT = 4;

const CROSSFADE_TIME = 300;

const BLUR_BRIGHTNESS = 0.65;
const BLUR_RADIUS = 90;

const Clock = GObject.registerClass(
class UnlockDialogClock extends St.BoxLayout {
    _init() {
        super._init({
            style_class: 'unlock-dialog-clock',
            orientation: Clutter.Orientation.VERTICAL,
        });

        this._time = new St.Label({
            style_class: 'unlock-dialog-clock-time',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._date = new St.Label({
            style_class: 'unlock-dialog-clock-date',
            x_align: Clutter.ActorAlign.CENTER,
        });

        this.add_child(this._time);
        this.add_child(this._date);

        this._wallClock = new GnomeDesktop.WallClock({time_only: true});
        this._wallClock.connect('notify::clock', this._updateClock.bind(this));

        this._updateClock();

        this.connect('destroy', this._onDestroy.bind(this));
    }

    _updateClock() {
        this._time.text = this._wallClock.clock.trim();

        const date = new Date();
        /* Translators: This is a time format for a date in
           long format */
        const dateFormat = Shell.util_translate_time_string(N_('%A %B %-d'));
        this._date.text = formatDateWithCFormatString(date, dateFormat);
    }

    _onDestroy() {
        this._wallClock.run_dispose();
    }
});

var UnlockDialogSwipeHint = GObject.registerClass(
class UnlockDialogSwipeHint extends St.Label {
    _init() {
        super._init({
            style_class: 'unlock-dialog-clock-hint',
            x_align: Clutter.ActorAlign.CENTER,
            opacity: 255,
        });

        const backend = this.get_context().get_backend();
        this._seat = backend.get_default_seat();
        this._seat.connectObject('notify::touch-mode',
            this._updateHint.bind(this), this);

        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._idleWatchId = this._idleMonitor.add_idle_watch(HINT_TIMEOUT * 1000, () => {
            this.ease({
                opacity: 255,
                duration: CROSSFADE_TIME,
            });
        });

        this._updateHint();

        this.connect('destroy', this._onDestroy.bind(this));
    }

    selectAuthHint(hint) {
        this._authHint = hint;
        this._updateHint();
    }

    _updateHint() {
        let text;

        if (this._authHint)
            text = this._authHint;
        else if (this._seat.touch_mode)
            text = _('Swipe up');
        else
            text = _('Click or press a key');

        this.text = text;
    }

    _onDestroy() {
        this._idleMonitor.remove_watch(this._idleWatchId);
    }
});

export const UnlockDialog = GObject.registerClass({
    Signals: {
        'wake-up-screen': {},
        'clock-shown': {},
        'activate-when-unlocked': {param_types: [GObject.TYPE_JSOBJECT]},
    },
}, class UnlockDialog extends St.Widget {
    _init(parentActor) {
        super._init({
            accessible_role: Atk.Role.WINDOW,
            style_class: 'unlock-dialog',
            visible: false,
            reactive: true,
        });

        parentActor.add_child(this);

        this._gdmClient = new Gdm.Client();

        try {
            this._gdmClient.set_enabled_extensions([
                Gdm.UserVerifierChoiceList.interface_info().name,
                Gdm.UserVerifierCustomJSON.interface_info().name,
            ]);
        } catch {
        }

        this._swipeTracker = new SwipeTracker.SwipeTracker(this,
            Clutter.Orientation.VERTICAL,
            Shell.ActionMode.ALL,
            {
                name: 'UnlockDialog swipe tracker',
            });
        this._swipeTracker.connect('begin', this._swipeBegin.bind(this));
        this._swipeTracker.connect('update', this._swipeUpdate.bind(this));
        this._swipeTracker.connect('end', this._swipeEnd.bind(this));

        const discreteScroll = new Clutter.ScrollController({
            flags: Clutter.ScrollControllerFlags.DISCRETE |
                Clutter.ScrollControllerFlags.SCROLL_VERTICAL,
        });
        discreteScroll.connect(
            'scroll',
            (_controller, _sprite, _source, _dx, dy) => {
                if (dy < 0)
                    this._showClock();
                else if (dy > 0)
                    this._showPrompt();
            });
        this.add_action(discreteScroll);

        this._keyController = new Clutter.KeyController();
        this._keyController.connect('key-press', () => this._onKeyPress());
        this.add_action(this._keyController);

        this._activePage = null;

        this._clickGesture = new Clutter.ClickGesture();
        this._clickGesture.connect('should-handle-sequence', (_gesture, event) => {
            return event.type() === Clutter.EventType.BUTTON_PRESS;
        });
        this._clickGesture.connect('recognize', () => this._showPrompt());
        this.add_action(this._clickGesture);

        // Background
        this._backgroundGroup = new Clutter.Actor();
        this.add_child(this._backgroundGroup);

        this._bgManagers = [];

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        themeContext.connectObject('notify::scale-factor',
            () => this._updateBackgroundEffects(), this);

        this._updateBackgrounds();
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._updateBackgrounds();
            this._updatePromptOrientation();
        }, this);

        this._userManager = AccountsService.UserManager.get_default();
        this._userName = GLib.get_user_name();
        this._user = this._userManager.get_user(this._userName);

        // Authentication & Clock stack
        this._stack = new Shell.Stack();
        this._stack.x_expand = true;
        this._stack.y_expand = true;

        this._clockNotificationsBox = new St.BoxLayout({
            style_class: 'clock-notifications-box',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._clockNotificationsBox.set_pivot_point(0.5, 0.5);

        this._clock = new Clock();
        this._clock.x_expand = true;

        this._notificationsBox = new Calendar.CalendarMessageList({
            isOnLockscreen: true,
        });
        this._notificationsSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.notifications',
        });
        Main.messageTray.connectObject(
            'source-added', (tray, source) => this._watchSource(source),
            'activate-when-unlocked', (tray, callback) =>
                this.emit('activate-when-unlocked', callback),
            this);
        // Those of apps that have a notification from before the lock
        Main.messageTray.getSources().forEach(source => this._watchSource(source));

        this._swipeUpHint = new UnlockDialogSwipeHint();

        this._buttonRow = new St.BoxLayout({
            x_align: Clutter.ActorAlign.CENTER,
            style_class: 'unlock-dialog-button-row',
        });

        this._clockNotificationsBox.add_child(this._clock);
        this._clockNotificationsBox.add_child(this._notificationsBox);
        this._clockNotificationsBox.add_child(this._swipeUpHint);
        this._clockNotificationsBox.add_child(this._buttonRow);

        this._stack.add_child(this._clockNotificationsBox);

        this._promptBox = new St.BoxLayout({
            style_class: 'prompt-box',
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.END,
        });
        this._promptBox.set_pivot_point(0.5, 0.5);
        this._stack.add_child(this._promptBox);

        // The prompt itself, with the input area below it or, on a phone lying
        // on its side, next to it
        this._promptColumn = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._promptBox.add_child(this._promptColumn);

        this._promptBoxHidden = true;
        this._promptBoxHeight = 0;
        this._promptBox.connect('notify::size', () => {
            this._promptBoxHeight = this._promptBox.allocation.get_height();
            if (this._promptBoxHidden)
                this._promptBox.translation_y = this._promptBoxHeight;
        });

        this._ensureAuthPrompt();

        this._showClock();

        this.allowCancel = false;

        Main.ctrlAltTabManager.addGroup(this, _('Unlock Window'), 'dialog-password-symbolic');


        // Switch User button
        this._otherUserButton = new St.Button({
            style_class: 'login-dialog-button switch-user-button',
            accessible_name: _('Log in as another user'),
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
            reactive: false,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.END,
            label: _('Switch User…'),
        });
        this._otherUserButton.connect('clicked', this._otherUserClicked.bind(this));

        this._screenSaverSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.screensaver'});

        this._screenSaverSettings.connectObject('changed::user-switch-enabled',
            this._updateUserSwitchVisibility.bind(this), this);

        this._lockdownSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
        this._lockdownSettings.connectObject('changed::disable-user-switching',
            this._updateUserSwitchVisibility.bind(this), this);

        this._user.connectObject(
            'notify::is-loaded', () => this._updateUserSwitchVisibility(),
            'notify::has-multiple-users', () => this._updateUserSwitchVisibility(),
            this);

        this._updateUserSwitchVisibility();

        // When parental controls session limits are enabled, the screen will be
        // locked upon reaching the time limit. In those cases, tweak the lock screen,
        // so that the children cannot unlock without parental supervision.
        Main.timeLimitsManager.connectObject(
            'notify::should-lock-session', () => this._updateAuthBlocked(),
            this);
        this._updateAuthBlocked();

        // Main Box
        const mainBox = new St.BoxLayout();
        mainBox.add_constraint(new Layout.MonitorConstraint({primary: true}));
        mainBox.add_child(this._stack);
        mainBox.add_child(this._otherUserButton);

        this.add_child(mainBox);

        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._idleWatchId = this._idleMonitor.add_idle_watch(IDLE_TIMEOUT * 1000, this._escape.bind(this));

        this.connect('destroy', this._onDestroy.bind(this));
    }

    _watchSource(source) {
        source.policy.connectObject('notify',
            () => this._maybeWakeUpScreenForSource(source), this);
        source.connectObject(
            'notification-added', () => this._maybeWakeUpScreenForSource(source),
            'destroy', () => source.policy.disconnectObject(this),
            this);
    }

    _maybeWakeUpScreenForSource(source) {
        if (!this._notificationsSettings.get_boolean('show-banners'))
            return;

        if (!source.policy.showInLockScreen)
            return;

        this.emit('wake-up-screen');
    }

    _onKeyPress() {
        const [, keyval, _, unichar] = this._keyController.get_key();
        if (keyval === Clutter.KEY_Shift_L ||
            keyval === Clutter.KEY_Shift_R ||
            keyval === Clutter.KEY_Shift_Lock ||
            keyval === Clutter.KEY_Caps_Lock)
            return Clutter.EVENT_PROPAGATE;

        if (keyval === Clutter.KEY_Escape) {
            this._authPrompt.clear();
            this._showClock();
            return Clutter.EVENT_STOP;
        }

        // Read before the prompt takes the focus: the entry gets this key only
        // if it had the focus when the key was pressed
        const focus = global.stage.key_focus;

        if (this._activePage !== this._promptBox)
            this._showPrompt();

        if (focus === this._authPrompt._entry.clutter_text)
            return Clutter.EVENT_PROPAGATE;

        if (GLib.unichar_isgraph(unichar))
            this._authPrompt.addCharacter(unichar);

        return Clutter.EVENT_PROPAGATE;
    }

    _selectAuthMechanism(authMechanism) {
        const oldMechanism = this._selectedAuthMechanism;

        if (authMechanism === oldMechanism)
            return;

        if (!this._authPrompt.selectMechanism(authMechanism)) {
            this._authMenuButton.setActiveItem(oldMechanism);
            return;
        }

        this._selectedAuthMechanism = authMechanism;

        this._swipeUpHint.selectAuthHint(authMechanism?.hint);
    }

    _createBackground(monitorIndex) {
        const monitor = Main.layoutManager.monitors[monitorIndex];
        const widget = new St.Widget({
            style_class: 'screen-shield-background',
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            effect: new Shell.BlurEffect({name: 'blur'}),
        });

        const bgManager = new Background.BackgroundManager({
            container: widget,
            monitorIndex,
            controlPosition: false,
        });

        this._bgManagers.push(bgManager);

        this._backgroundGroup.add_child(widget);
    }

    _updateBackgroundEffects() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);

        for (const widget of this._backgroundGroup) {
            const effect = widget.get_effect('blur');

            if (effect) {
                effect.set({
                    brightness: BLUR_BRIGHTNESS,
                    radius: BLUR_RADIUS * themeContext.scale_factor,
                });
            }
        }
    }

    _updateBackgrounds() {
        for (let i = 0; i < this._bgManagers.length; i++)
            this._bgManagers[i].destroy();

        this._bgManagers = [];
        this._backgroundGroup.destroy_all_children();

        for (let i = 0; i < Main.layoutManager.monitors.length; i++)
            this._createBackground(i);
        this._updateBackgroundEffects();
    }

    _ensureAuthPrompt() {
        if (!this._authPrompt) {
            const screenLockSecret = ScreenLockSecret.readScreenLockSecret(this._userName);
            const pinLength = ScreenLockSecret.pinLengthOf(screenLockSecret);
            const pinEntryIndicator = new AuthPrompt.PinEntryIndicator(pinLength);
            pinEntryIndicator.y_align = Clutter.ActorAlign.END;
            pinEntryIndicator.x_align = Clutter.ActorAlign.CENTER;
            this._pinEntryIndicator = pinEntryIndicator;

            this._pinUnlockKeyboard = new AuthPrompt.PinUnlockKeyboard();
            this._pinUnlockKeyboard.y_align = Clutter.ActorAlign.CENTER;
            this._pinUnlockKeyboard.x_align = Clutter.ActorAlign.CENTER;

            this._authPrompt = new AuthPrompt.AuthPrompt(this._gdmClient,
                AuthPrompt.AuthPromptMode.UNLOCK_ONLY);
            this._authPrompt.connect('cancelled', this._fail.bind(this));
            this._authPrompt.connect('reset', this._onReset.bind(this));
            this._authPrompt.connect('loading', this._onLoading.bind(this));
            this._authPrompt.connect('mechanisms-changed', this._onMechanismsChanged.bind(this));
            this._authPrompt.connect('failed', () => {
                wiggle(pinEntryIndicator);
            });

            this._authPrompt._entry.clutter_text.connect('text-changed', () => {
                const textLen = this._authPrompt._entry.clutter_text.buffer.get_length();
                pinEntryIndicator.setActiveDigits(textLen);

                if (ScreenLockSecret.shouldSubmitPin(textLen, pinLength, this._keypadShown)) {
                    pinEntryIndicator.setIsLoading(true);
                    this._authPrompt._entry.clutter_text.activate();
                }
            });

            this._pinUnlockKeyboard.connect('char', (k, char) => {
                this._authPrompt.addCharacter(char);
            });
            this._pinUnlockKeyboard.connect('delete-last', () => {
                this._authPrompt.deleteLastCharacter();
            });
            this._pinUnlockKeyboard.connect('delete-all', () => {
                this._authPrompt.clear();
            });
            this._pinUnlockKeyboard.connect('show-full-keyboard',
                () => this._showKeypad(false));

            this._promptColumn.add_child(pinEntryIndicator);
            this._promptColumn.add_child(this._authPrompt);

            // Auth mechanism selection (web login, passkey, ...); see the
            // matching upstream UI in 51's unlockDialog. TODO: placement
            // needs mobile design attention.
            this._authMenuButton = new AuthMenuButton.AuthMenuButton({
                accessible_name: _('Login Options'),
                visible: false,
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._authMenuButton.connect('active-item-changed', () => {
                const authMechanism = this._authMenuButton.getActiveItem();
                if (!authMechanism)
                    return;

                this._selectAuthMechanism(authMechanism);
                this._authMenuButton.closeMenu();
            });
            this._promptColumn.add_child(this._authMenuButton);

            this._authIndicatorButton = new AuthMenuButton.AuthMenuButtonIndicator({
                accessible_name: _('Background Authentication Methods'),
                animateVisibility: true,
                visible: false,
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._promptColumn.add_child(this._authIndicatorButton);

            this._promptBox.add_child(this._createInputArea());

            // A password of letters can't be typed on the keypad, and the
            // keypad would submit it at the PIN's length
            this._keypadByDefault = screenLockSecret.form !== 'password';

            if (Main.layoutManager.size_class === SizeClass.XSMALL) {
                this._authPrompt.y_align = Clutter.ActorAlign.END;
                this._authPrompt.y_expand = false;
                this._authPrompt.user_info_visible = false;
                this._showKeypad(this._keypadByDefault);
            } else {
                this._authPrompt.y_align = Clutter.ActorAlign.CENTER;
                this._inputArea.hide();
                pinEntryIndicator.hide();
                this._keypadShown = false;
            }
        }

        this._updatePromptOrientation();

        const {verificationStatus} = this._authPrompt;
        switch (verificationStatus) {
        case AuthPromptStatus.NOT_VERIFYING:
        case AuthPromptStatus.VERIFICATION_CANCELLED:
        case AuthPromptStatus.VERIFICATION_FAILED:
            this._authPrompt.reset();
            this._authPrompt.updateSensitivity(
                {sensitive: verificationStatus === AuthPromptStatus.NOT_VERIFYING});
        }

        this._updateAuthBlocked();
    }

    // On its side, a phone is not high enough for the prompt and the keypad below
    // each other: the lower keys would be off the screen, and the buttons in their
    // place under the on-screen keyboard
    _updatePromptOrientation() {
        const {primaryMonitor, size_class: sizeClass} = Main.layoutManager;
        const sideBySide = sizeClass === SizeClass.XSMALL &&
            primaryMonitor?.width > primaryMonitor?.height;

        this._promptBox.orientation = sideBySide
            ? Clutter.Orientation.HORIZONTAL
            : Clutter.Orientation.VERTICAL;
        this._promptBox.layout_manager.homogeneous = sideBySide;
        this._promptBox.y_align = sideBySide
            ? Clutter.ActorAlign.FILL
            : Clutter.ActorAlign.END;
    }

    // Below the prompt: the PIN keypad and, in its place when a password is
    // typed, the buttons the on-screen keyboard leaves free. The two share the
    // space, so the sheet is as high either way
    _createInputArea() {
        const keypadBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
        });
        keypadBox.add_child(this._pinUnlockKeyboard);
        this._emergencyButton = this._createEmergencyButton();
        keypadBox.add_child(this._emergencyButton);

        this._passwordActions = new St.BoxLayout({
            style_class: 'password-actions',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            y_expand: true,
        });
        this._useKeypadButton = new St.Button({
            style_class: 'use-keypad-button',
            label: _('Use PIN'),
        });
        this._useKeypadButton.connect('clicked',
            () => this._showKeypad(true));
        this._passwordActions.add_child(this._useKeypadButton);
        this._passwordEmergencyButton = this._createEmergencyButton();
        this._passwordActions.add_child(this._passwordEmergencyButton);

        this._inputArea = new St.Widget({
            style_class: 'unlock-dialog-input-area',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
        });
        this._inputArea.add_child(keypadBox);
        this._inputArea.add_child(this._passwordActions);
        return this._inputArea;
    }

    _createEmergencyButton() {
        const button = new St.Button({
            style_class: 'emergency-call-button',
            label: _('Emergency'),
            x_align: Clutter.ActorAlign.CENTER,
        });
        const callsApp = Shell.AppSystem.get_default().lookup_app('org.gnome.Calls.desktop');
        if (!callsApp)
            button.add_style_class_name('unavailable');
        button.connect('clicked', () => {
            // Not the app itself, which has the dial pad, the history and the
            // contacts: only the emergency numbers it knows
            if (callsApp)
                this._showEmergencyCallDialog();
        });
        return button;
    }

    _showEmergencyCallDialog() {
        if (this._emergencyCallDialog)
            return;

        this._emergencyCallDialog = new EmergencyCallDialog();
        this._emergencyCallDialog.connect('destroy',
            () => (this._emergencyCallDialog = null));
        this._emergencyCallDialog.open();
    }

    // The phone's two ways in: the PIN keypad with a dot per digit, or the
    // prompt's entry with the on-screen keyboard
    _showKeypad(shown) {
        this._keypadShown = shown;

        // What is not shown keeps its place, so that the sheet stays as high
        this._pinUnlockKeyboard.setShown(shown);
        this._pinEntryIndicator.opacity = shown ? 255 : 0;
        this._emergencyButton.opacity = shown ? 255 : 0;
        this._emergencyButton.reactive = shown;
        this._passwordActions.visible = !shown;
        this._useKeypadButton.visible = this._keypadByDefault;

        // What was typed for one does not carry over to the other
        this._authPrompt._entry.text = '';
        this._syncEntry();
    }

    // The entry takes the focus, and with it the on-screen keyboard, only
    // while the prompt is on screen
    _syncEntry() {
        if (Main.layoutManager.size_class !== SizeClass.XSMALL)
            return;

        this._authPrompt.mayFocusEntry = this._activePage === this._promptBox;
        // Set again even if unchanged: this brings back an entry that clear()
        // hid while its question stays open
        this._authPrompt.mayShowEntry = !this._keypadShown;
    }

    // The clock is up: forget what was typed, and a switch to the other input
    _onPromptHidden() {
        this._emergencyCallDialog?.close();
        this._authPrompt.clear();
        if (Main.layoutManager.size_class === SizeClass.XSMALL)
            this._showKeypad(this._keypadByDefault);
    }

    _maybeDestroyAuthPrompt() {
        const focus = global.stage.key_focus;
        if (focus === null ||
            (this._authPrompt && this._authPrompt.contains(focus)) ||
            (this._otherUserButton && focus === this._otherUserButton))
            this.grab_key_focus();

        if (this._authPrompt) {
            this._authPrompt.destroy();
            this._authPrompt = null;
        }

        if (this._authMenuButton) {
            this._authMenuButton.destroy();
            this._authMenuButton = null;
        }

        if (this._authIndicatorButton) {
            this._authIndicatorButton.destroy();
            this._authIndicatorButton = null;
        }

        if (this._inputArea) {
            this._inputArea.destroy();
            this._inputArea = null;
            this._pinUnlockKeyboard = null;
        }

        if (this._pinEntryIndicator) {
            this._pinEntryIndicator.destroy();
            this._pinEntryIndicator = null;
        }
    }

    _showClock() {
        if (this._activePage === this._clockNotificationsBox)
            return;

        this._activePage = this._clockNotificationsBox;
        this.emit('clock-shown');

        this._clickGesture.enabled = true;

        this._promptBox.ease({
            translation_y: this._promptBoxHeight,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            duration: 250,
            onStopped: () => {
                this._promptBoxHidden = this._activePage === this._clockNotificationsBox;
                if (this._promptBoxHidden)
                    this._onPromptHidden();
            },
        });
    }

    _showPrompt() {
        if (this._activePage === this._promptBox)
            return;


        this._activePage = this._promptBox;

        this._clickGesture.enabled = false;
        this._promptBoxHidden = false;
        this._syncEntry();

        this._promptBox.ease({
            translation_y: 0,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            duration: 250,
            onStopped: () => {
                this._promptBoxHidden = this._activePage === this._clockNotificationsBox;
                if (this._promptBoxHidden)
                    this._onPromptHidden();
            },
        });
    }

    _fail() {
        this._pinEntryIndicator.setIsLoading(false);

        this._showClock();

        this._authPrompt.reset();
        this._authPrompt.updateSensitivity({sensitive: true});
    }

    _onReset(authPrompt, resetType) {
        this._pinEntryIndicator.setIsLoading(false);

        let userName;
        if (resetType !== AuthPrompt.ResetType.DONT_PROVIDE_USERNAME) {
            this._authPrompt.setUser(this._user);
            userName = this._userName;
        } else {
            userName = null;
        }

        this._authPrompt.begin({userName});
    }

    _onLoading(_authPrompt, isLoading) {
        this._authMenuButton.reactive = !isLoading;
    }

    _onMechanismsChanged(_authPrompt, {mechanisms, selectedMechanism}) {
        this._authMenuButton.clearItems({
            sectionName: PRIMARY_UNLOCK_METHOD_SECTION_NAME,
        });

        this._authIndicatorButton.clearItems();

        if (mechanisms.length === 0)
            return;

        for (const m of mechanisms) {
            if (m.selectable) {
                this._authMenuButton.addItem({
                    sectionName: PRIMARY_UNLOCK_METHOD_SECTION_NAME,
                    ...m,
                });
            } else {
                this._authIndicatorButton.addItem(m);
            }
        }

        if (Object.keys(selectedMechanism).length > 0)
            this._authMenuButton.setActiveItem(selectedMechanism);

        this._authIndicatorButton.updateDescriptionLabel();
    }

    _escape() {
        this._showClock();
    }

    // The screen shield cancels the dialog when the session goes idle: go
    // back to the clock, as Escape does, without cancelling the auth prompt
    cancel() {
        this._showClock();
    }

    cancelUnlock() {
        this._showClock();
    }

    _swipeBegin(tracker, monitor) {
        if (monitor !== Main.layoutManager.primaryIndex)
            return;

        this._promptBox.remove_transition('translation-y');

        const progress = 1 - (this._promptBox.translation_y / this._promptBoxHeight);
        tracker.confirmSwipe(this._promptBoxHeight,
            [0, 1],
            progress,
            progress);
    }

    _swipeUpdate(tracker, progress) {
        this._promptBox.translation_y = (1 - progress) * this._promptBoxHeight;
    }

    _swipeEnd(tracker, duration, endProgress, endCb) {
        this._activePage = endProgress
            ? this._promptBox
            : this._clockNotificationsBox;

        this._clickGesture.enabled = this._activePage === this._clockNotificationsBox;
        this._syncEntry();

        this._promptBox.ease({
            translation_y: (1 - endProgress) * this._promptBoxHeight,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            duration,
            onStopped: () => {
                this._promptBoxHidden = this._activePage === this._clockNotificationsBox;
                if (this._promptBoxHidden)
                    this._onPromptHidden();

                endCb();
            },
        });
    }

    _otherUserClicked() {
        this._authPrompt.connect('destroy', () => Gdm.goto_login_session_sync(null));
        this._authPrompt.cancel();
    }

    _onDestroy() {
        this.popModal();
        this._emergencyCallDialog?.close();

        if (this._idleWatchId) {
            this._idleMonitor.remove_watch(this._idleWatchId);
            this._idleWatchId = 0;
        }

        if (this._gdmClient) {
            this._gdmClient = null;
            delete this._gdmClient;
        }

        this._swipeTracker.destroy();
    }

    _updateUserSwitchVisibility() {
        this._otherUserButton.visible =
            Main.layoutManager.size_class !== SizeClass.XSMALL &&
            this._userManager.can_switch() &&
            this._userManager.has_multiple_users &&
            this._screenSaverSettings.get_boolean('user-switch-enabled') &&
            !this._lockdownSettings.get_boolean('disable-user-switching') &&
            this._promptBox.visible;
    }

    _updateAuthBlocked() {
        this._authPrompt?.setAuthBlocked(
            Main.timeLimitsManager.shouldLockSession);
    }


    finish(onComplete) {
        if (!this._authPrompt) {
            onComplete();
            return;
        }

        this._authPrompt.finish(onComplete);
    }

    open() {
        this.show();

        if (this._isModal)
            return true;

        const grab = Main.pushModal(Main.uiGroup,
            {actionMode: Shell.ActionMode.UNLOCK_SCREEN});
        this._grab = grab;
        this._isModal = true;

        return true;
    }

    activate() {
        this._showPrompt();
    }

    popModal() {
        if (this._isModal) {
            Main.popModal(this._grab);
            this._grab = null;
            this._isModal = false;
        }
    }
});
