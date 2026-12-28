import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Signals from '../misc/signals.js';

import * as GnomeSession from '../misc/gnomeSession.js';
import * as OVirt from '../gdm/oVirt.js';
import * as LoginManager from '../misc/loginManager.js';
import * as Lightbox from './lightbox.js';
import * as Main from './main.js';
import * as Overview from './overview.js';
import * as MessageTray from './messageTray.js';
import * as ShellDBus from './shellDBus.js';
import * as SmartcardManager from '../gdm/smartcardManager.js';

import {adjustAnimationTime} from '../misc/animationUtils.js';
import {BusNameProcess} from '../misc/busNameProcess.js';
import {PhoneCalls} from '../misc/phoneCalls.js';

const SCREENSAVER_SCHEMA = 'org.gnome.desktop.screensaver';
const LOCK_ENABLED_KEY = 'lock-enabled';
const LOCK_DELAY_KEY = 'lock-delay';

const LOCKDOWN_SCHEMA = 'org.gnome.desktop.lockdown';
const DISABLE_LOCK_KEY = 'disable-lock-screen';

const LOCKED_STATE_STR = 'screenShield.locked';

// The app ids of the two windows that show on top of the lock screen. This is
// the window Calls has for calls. Its other windows have the app id of the app,
// and stay behind the lock screen: the dial pad, the history and the contacts
// are for the user who unlocked
const CALL_WINDOW_APP_ID = 'org.gnome.Calls.CallWindow';

// And this is the window Clocks has as long as an alarm or a timer rings, with
// nothing but the buttons to stop it and to snooze. The main window of Clocks
// has the app id of the app, and stays behind the lock screen
const RINGING_WINDOW_APP_ID = 'org.gnome.clocks.Ringing';
const CLOCKS_NAME = 'org.gnome.clocks';
const CLOCKS_PROGRAM = '/usr/bin/gnome-clocks';

// ScreenShield animation time
// - STANDARD_FADE_TIME is used when the session goes idle
// - MANUAL_FADE_TIME is used for lowering the shield when asked by the user,
//   or when cancelling the dialog
// - SHIELD_SLIDE_UP_TIME is used when raising the shield before unlocking
const STANDARD_FADE_TIME = 10000;
const MANUAL_FADE_TIME = 300;
const SHIELD_SLIDE_UP_TIME = 300;

/**
 * If you are setting org.gnome.desktop.session.idle-delay directly in dconf,
 * rather than through System Settings, you also need to set
 * org.gnome.settings-daemon.plugins.power.sleep-display-ac and
 * org.gnome.settings-daemon.plugins.power.sleep-display-battery to the same value.
 * This will ensure that the screen blanks at the right time when it fades out.
 * https://bugzilla.gnome.org/show_bug.cgi?id=668703 explains the dependency.
 */
export class ScreenShield extends Signals.EventEmitter {
    constructor() {
        super();

        this.actor = Main.layoutManager.screenShieldGroup;
        this.actor.reactive = true;
        this.actor.style = 'background-color: #191919;';

        this._lockScreenState = MessageTray.State.HIDDEN;
        this._lockScreenGroup = new St.Widget({
            x_expand: true,
            y_expand: true,
            reactive: true,
            can_focus: true,
            name: 'lockScreenGroup',
            visible: false,
        });

        this._lockDialogGroup = new St.Widget({
            x_expand: true,
            y_expand: true,
            reactive: true,
            can_focus: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            name: 'lockDialogGroup',
            // The dialog is as wide as the screen, not as its widest
            // content would like to be, such as a long title
            layout_manager: new Clutter.BinLayout(),
            // It is next to the windows shown on the lock screen, and above
            // them: whatever sticks out of it would take their input
            clip_to_allocation: true,
        });

        this.actor.add_child(this._lockScreenGroup);

        this._presence = new GnomeSession.Presence((proxy, error) => {
            if (error) {
                logError(error, 'Error while reading gnome-session presence');
                return;
            }

            this._onStatusChanged(proxy.status);
        });
        this._presence.connectSignal('StatusChanged', (proxy, senderName, [status]) => {
            this._onStatusChanged(status);
        });

        this._screenSaverDBus = new ShellDBus.ScreenSaverDBus(this);

        this._smartcardManager = SmartcardManager.getSmartcardManager();
        this._smartcardManager.connect('smartcard-inserted',
            (manager, token) => {
                if (this._isLocked && token.UsedToLogin)
                    this._activateDialog();
            });

        this._credentialManagers = {};
        this.addCredentialManager(OVirt.SERVICE_NAME, OVirt.getOVirtCredentialsManager());

        this._loginManager = LoginManager.getLoginManager();
        this._loginManager.connect('prepare-for-sleep',
            this._prepareForSleep.bind(this));

        // The unlock prompt is of no use while the display is off; go back to
        // the clock page whenever the display leaves the ON state. That needs
        // the power save mode, which only a mutter that exports it can give
        // (MetaMonitorManager:power-save-mode and Meta.PowerSaveMode). Where
        // mutter keeps the mode private, every change would throw on the
        // missing enum, so the handler is not connected at all.
        this._monitorManager = global.backend.get_monitor_manager();
        if (Meta.PowerSaveMode) {
            this._monitorManager.connectObject('power-save-mode-changed', () => {
                if (this._monitorManager.power_save_mode !== Meta.PowerSaveMode.ON)
                    this.cancelUnlock();
            }, this);
        }

        this._loginSession = null;
        this._getLoginSession();

        this._settings = new Gio.Settings({schema_id: SCREENSAVER_SCHEMA});
        this._settings.connect(`changed::${LOCK_ENABLED_KEY}`, this._syncInhibitor.bind(this));

        this._lockSettings = new Gio.Settings({schema_id: LOCKDOWN_SCHEMA});
        this._lockSettings.connect(`changed::${DISABLE_LOCK_KEY}`, this._syncInhibitor.bind(this));

        this._grab = null;
        this._isGreeter = false;
        this._isActive = false;
        this._isLocked = false;
        this._afterUnlock = null;
        this._inUnlockAnimation = false;
        this._inhibited = false;
        this._activationTime = 0;
        this._becameActiveId = 0;
        this._lockTimeoutId = 0;
        this._fadeTimeoutId = 0;
        this._waitForInput = false;
        this._inputFilterId = 0;
        this._acceleratorId = 0;
        this._lockScheduledAt = 0;
        this._lockDueAt = 0;

        // Windows shown on top of the lock screen, and the original parents of
        // their actors
        this._overlayWindows = new Map();

        // Windows that mapped and were not found to be one of those yet
        this._newWindows = new Set();
        this._refocusLaterId = 0;

        this._callWindowAppId = CALL_WINDOW_APP_ID;
        this._phoneCalls = new PhoneCalls();
        this._phoneCalls.connect('changed', () => {
            this._syncOverlayWindows();
            Shell.util_set_watchdog_in_call(this._phoneCalls.ongoing);
        });
        this._clocksProcess = new BusNameProcess(CLOCKS_NAME,
            Gio.DBus.session, CLOCKS_PROGRAM);
        this._clocksProcess.connect('changed', () => this._syncOverlayWindows());
        global.window_manager.connectObject('map',
            (shellwm, actor) => this._onWindowMapped(actor), this);
        global.display.connectObject('notify::focus-window',
            () => this._syncKeyFocus(), this);

        // The "long" lightbox is used for the longer (20 seconds) fade from session
        // to idle status, the "short" is used for quickly fading to black when locking
        // manually
        this._longLightbox = new Lightbox.Lightbox(Main.uiGroup, {
            inhibitEvents: true,
            fadeFactor: 1,
        });
        this._longLightbox.connect('notify::active', this._onLongLightbox.bind(this));
        this._shortLightbox = new Lightbox.Lightbox(Main.uiGroup, {
            inhibitEvents: true,
            fadeFactor: 1,
        });
        this._shortLightbox.connect('notify::active', this._onShortLightbox.bind(this));

        // The windows shown on the lock screen sit to the right of the lock
        // screen dialog, and a swipe moves between the two
        this._overlayWindowGroup = global.compositor.get_overlay_window_group();
        this._overlayWindowGroup.get_parent().remove_child(this._overlayWindowGroup);
        this.actor.add_child(this._overlayWindowGroup);
        // The shield's BinLayout centers children that don't expand, and the
        // window group has no size of its own: let it cover the shield, so
        // its windows stay where they are on the stage
        this._overlayWindowGroup.set({x_expand: true, y_expand: true});
        this.actor.add_child(this._lockDialogGroup);

        this._lockDialogGroup.connect('notify::translation-x',
            () => this._syncOverlayWindowGroupPosition());
        Main.layoutManager.connect('monitors-changed',
            () => this._showOverlayWindows(this._showingOverlayWindows, false));
        this._syncOverlayWindowGroupPosition();

        this._showingOverlayWindows = false;

        this._panGesture = new Clutter.PanGesture({
            pan_axis: Clutter.PanAxis.X,
            max_n_points: 1,
            name: 'lockscreen window pan gesture',
        });
        this._panGesture.connect('may-recognize', this._panMayRecognize.bind(this));
        this._panGesture.connect('recognize', this._panBegin.bind(this));
        this._panGesture.connect('pan-update', this._panUpdate.bind(this));
        this._panGesture.connect('end', this._panEnd.bind(this));
        this._panGesture.connect('cancel', this._panCancel.bind(this));
        this.actor.add_action(this._panGesture);

        this.idleMonitor = global.backend.get_core_idle_monitor();
        this._cursorTracker = global.backend.get_cursor_tracker();

        this._motionListener = new Clutter.MotionController({
            enabled: false,
        });
        this._motionListener.connect('motion', () => this._showPointer());
        this._lockDialogGroup.add_action(this._motionListener);

        this._syncInhibitor();
    }

    _panMayRecognize(gesture) {
        if (this._showingOverlayWindows) {
            const beginX = gesture.get_begin_centroid().x;
            return beginX < Main.layoutManager.primaryMonitor.x + 30;
        }

        return this._overlayWindows.size > 0;
    }

    _panBegin(_gesture) {
        this._panWidth = Main.layoutManager.primaryMonitor.width;
    }

    _panUpdate(gesture) {
        const latestDeltaVec = gesture.get_delta();

        this._lockDialogGroup.translation_x += latestDeltaVec.get_x();
        if (this._lockDialogGroup.translation_x > 0)
            this._lockDialogGroup.translation_x = 0;
    }

    _panEnd(gesture) {
        const velocityX = gesture.get_velocity().get_x();

        if (this._showingOverlayWindows) {
            const remainingWidth = this._panWidth - (this._panWidth + this._lockDialogGroup.translation_x);
            const gestureSuccess =
                velocityX > 0.9 || (remainingWidth < this._panWidth * 0.75 && velocityX >= 0);

            if (gestureSuccess) {
                this._lockDialogGroup.ease({
                    translation_x: 0,
                    duration: Math.clamp(remainingWidth / Math.abs(velocityX), 160, 450),
                    mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                    onComplete: () => {
                        this._showingOverlayWindows = false;
                    },
                });
            } else {
                this._lockDialogGroup.ease({
                    translation_x: -this._panWidth,
                    duration: Math.clamp((this._panWidth - remainingWidth) / Math.abs(velocityX), 100, 250),
                    mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                });
            }
        } else {
            const remainingWidth = this._panWidth + this._lockDialogGroup.translation_x;
            const gestureSuccess =
                velocityX < -0.9 || (remainingWidth < this._panWidth * 0.75 && velocityX <= 0);

            if (gestureSuccess) {
                this._lockDialogGroup.ease({
                    translation_x: -this._panWidth,
                    duration: Math.clamp(remainingWidth / Math.abs(velocityX), 160, 450),
                    mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                    onComplete: () => {
                        this._showingOverlayWindows = true;
                    },
                });
            } else {
                this._lockDialogGroup.ease({
                    translation_x: 0,
                    duration: Math.clamp((this._panWidth - remainingWidth) / Math.abs(velocityX), 100, 250),
                    mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                });
            }
        }
    }

    _panCancel(_gesture) {
        if (this._showingOverlayWindows)
            this._lockDialogGroup.translation_x = -this._panWidth;
        else
            this._lockDialogGroup.translation_x = 0;
    }

    async _getLoginSession() {
        this._loginSession = await this._loginManager.getCurrentSessionProxy();
        if (!this._loginSession)
            return;

        this._loginSession.connectSignal('Lock',
            () => this.lock(false));
        this._loginSession.connectSignal('Unlock',
            () => this.deactivate(false));
        this._loginSession.connect('g-properties-changed',
            () => this._syncInhibitor());
        this._syncInhibitor();
    }

    _syncOverlayWindowGroupPosition() {
        // Window actors keep their positions on the stage, so the group only
        // moves along with the lock screen dialog
        const width = Main.layoutManager.primaryMonitor?.width ?? 0;
        this._overlayWindowGroup.translation_x =
            this._lockDialogGroup.translation_x + width;
    }

    _showOverlayWindows(show, animate = true) {
        const width = Main.layoutManager.primaryMonitor?.width ?? 0;
        this._lockDialogGroup.ease({
            translation_x: show ? -width : 0,
            duration: animate ? 350 : 0,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            onComplete: () => {
                this._showingOverlayWindows = show;
            },
        });
    }

    _setActive(active) {
        const prevIsActive = this._isActive;
        this._isActive = active;

        if (prevIsActive !== this._isActive)
            this.emit('active-changed');

        this._syncInhibitor();
    }

    _setLocked(locked) {
        const prevIsLocked = this._isLocked;
        this._isLocked = locked;
        this._stopWaitingForInput();

        if (prevIsLocked !== this._isLocked) {
            this._syncOverlayWindows();
            this.emit('locked-changed');
        }

        if (this._loginSession)
            this._loginSession.SetLockedHintAsync(locked).catch(logError);
    }

    /**
     * Whether a window may show on top of the lock screen: only the call window
     * of Calls, and only during a call, and the window of Clocks for what rings.
     *
     * An app picks its app id itself, so the window also has to be of the
     * process that owns the name of the app on the session bus. The process of a
     * Wayland client is what the kernel says, that of an X11 client is not.
     *
     * @param {Meta.Window} window - the window
     * @returns {boolean}
     */
    _mayShowWhenLocked(window) {
        return window.get_client_type() === Meta.WindowClientType.WAYLAND &&
            window.get_sandboxed_app_id() === null &&
            window.get_window_type() === Meta.WindowType.NORMAL &&
            (this._isCallWindow(window) || this._isRingingWindow(window));
    }

    _isCallWindow(window) {
        return this._phoneCalls.ongoing &&
            this._phoneCalls.pid > 0 &&
            window.get_pid() === this._phoneCalls.pid &&
            window.get_wm_class() === this._callWindowAppId;
    }

    // Clocks does not run all the time, and any app can take a name that is
    // free. So this also asks for the program
    _isRingingWindow(window) {
        return this._clocksProcess.pid > 0 &&
            this._clocksProcess.runsProgram &&
            window.get_pid() === this._clocksProcess.pid &&
            window.get_wm_class() === RINGING_WINDOW_APP_ID;
    }

    _syncOverlayWindows() {
        if (this._isGreeter)
            return;

        const windows = global.get_window_actors()
            .map(actor => actor.meta_window)
            .filter(window => this._mayShowWhenLocked(window));
        const isNew = windows.some(window => this._newWindows.has(window));
        windows.forEach(window => this._forgetNewWindow(window));

        // A call or an alarm while the screen is off but not locked yet
        // would wake up the screen, and with that unlock it, with nobody there
        if (isNew && this._isActive && !this._isLocked &&
            this._settings.get_boolean(LOCK_ENABLED_KEY)) {
            // Comes back here for the windows
            this.lock(false);
        }

        if (this._isLocked) {
            for (const window of [...this._overlayWindows.keys()]) {
                if (!windows.includes(window))
                    this._removeOverlayWindow(window);
            }
            windows.forEach(window => this._addOverlayWindow(window));
        }

        if (isNew)
            this._wakeUpScreen();
    }

    _restoreOverlayWindows() {
        for (const window of [...this._overlayWindows.keys()])
            this._restoreOverlayWindow(window);
    }

    _restoreOverlayWindow(window) {
        const parent = this._overlayWindows.get(window);
        this._overlayWindows.delete(window);
        window.disconnectObject(this);

        const overlayWindowGroup = global.compositor.get_overlay_window_group();
        const actor = window.get_compositor_private();
        if (actor?.get_parent() === overlayWindowGroup) {
            overlayWindowGroup.remove_child(actor);
            parent.add_child(actor);
        }
    }

    _onWindowMapped(actor) {
        const window = actor.meta_window;

        // Whether this window may show may only turn out later, when Calls
        // tells about the call or the process of the app is known
        this._newWindows.add(window);
        window.connectObject('unmanaged',
            () => this._onWindowUnmanaged(window), this);
        this._syncOverlayWindows();
    }

    _forgetNewWindow(window) {
        if (this._newWindows.delete(window) && !this._overlayWindows.has(window))
            window.disconnectObject(this);
    }

    _onWindowUnmanaged(window) {
        this._newWindows.delete(window);
        if (this._overlayWindows.has(window))
            this._removeOverlayWindow(window);
        else
            window.disconnectObject(this);
    }

    _addOverlayWindow(window) {
        if (this._overlayWindows.has(window))
            return;

        const actor = window.get_compositor_private();
        const parent = actor.get_parent();
        this._overlayWindows.set(window, parent);
        parent.remove_child(actor);
        global.compositor.get_overlay_window_group().add_child(actor);
        window.connectObject(
            'unmanaged', () => this._onWindowUnmanaged(window),
            'notify::wm-class', () => this._syncOverlayWindows(),
            'notify::window-type', () => this._syncOverlayWindows(),
            this);

        // While the screen is off, show the window right away: it is what
        // waking up the screen reveals
        this._showOverlayWindows(true, this._becameActiveId === 0);
        Main.activateWindow(window);
    }

    _removeOverlayWindow(window) {
        this._restoreOverlayWindow(window);

        // The window took the key focus from the lock screen
        this._dialog?.grab_key_focus();

        if (this._overlayWindows.size === 0)
            this._showOverlayWindows(false);
    }

    // A window that opens behind the lock screen may get the focus, and with
    // it what is typed, and switch to a workspace without the window shown
    _syncKeyFocus() {
        const window = global.display.focus_window;
        if (!this._isLocked || this._isGreeter || !window ||
            this._overlayWindows.has(window))
            return;

        if (!global.stage.key_focus)
            this._dialog?.grab_key_focus();

        if (this._overlayWindows.size === 0 || this._refocusLaterId)
            return;

        // Not from within the change of the focus
        const laters = global.compositor.get_laters();
        this._refocusLaterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._refocusLaterId = 0;
            this._refocusOverlayWindow();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refocusOverlayWindow() {
        const window = [...this._overlayWindows.keys()].at(-1);
        if (!this._isLocked || !window)
            return;

        const {key_focus: keyFocus} = global.stage;
        Main.activateWindow(window);

        // Leave the focus where the user types the password
        if (this._lockDialogGroup.translation_x === 0)
            keyFocus?.grab_key_focus();
    }

    _activateDialog() {
        if (this._isLocked) {
            this._ensureUnlockDialog(true /* allowCancel */);
            this._dialog.activate();
        } else {
            this.deactivate(true /* animate */);
        }
    }

    _maybeCancelDialog() {
        if (!this._dialog)
            return;

        this._dialog.cancel();
    }

    _becomeModal() {
        if (this._grab)
            return;

        this._grab = Main.pushModal(Main.uiGroup, {
            actionMode: Shell.ActionMode.LOCK_SCREEN,
        });
    }

    async _syncInhibitor() {
        const lockEnabled = this._settings.get_boolean(LOCK_ENABLED_KEY);
        const lockLocked = this._lockSettings.get_boolean(DISABLE_LOCK_KEY);
        const inhibit = !!this._loginSession && this._loginSession.Active &&
                         !this._isActive && lockEnabled && !lockLocked &&
                         !!Main.sessionMode.unlockDialog;

        if (inhibit === this._inhibited)
            return;

        this._inhibited = inhibit;

        this._inhibitCancellable?.cancel();
        this._inhibitCancellable = new Gio.Cancellable();

        if (inhibit) {
            try {
                this._inhibitor = await this._loginManager.inhibit(
                    _('GNOME needs to lock the screen'),
                    this._inhibitCancellable);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    log('Failed to inhibit suspend: %s'.format(e.message));
            }
        } else {
            this._inhibitor?.close(null);
            this._inhibitor = null;
        }
    }

    _prepareForSleep(loginManager, aboutToSuspend) {
        Shell.util_set_watchdog_sleeping(aboutToSuspend);

        if (aboutToSuspend) {
            this._dialog?.cancel();
            if (!this._settings.get_boolean(LOCK_ENABLED_KEY) || this._isLocked)
                return;

            const lockDelay = this._settings.get_uint(LOCK_DELAY_KEY);
            if (lockDelay === 0) {
                this.lock(true);
                return;
            }

            this._scheduleLock(lockDelay * 1000);
            this._waitForInput = true;
            if (!this._isActive)
                this.activate(true);
        } else if (this._waitForInput) {
            this._showUntilInput();
        } else {
            this._wakeUpScreenForUser();
        }
    }

    // The system woke up within the lock delay, and nothing says what ended the
    // suspend: the power key, whose press may get lost, or a call or a timer
    // with nobody there. So show the lock screen, not locked, and go back to
    // the session with the first input. Without any the delay runs out
    _showUntilInput() {
        this._lockIfDue();
        if (this._lockTimeoutId === 0) {
            // Locked by now, or not to be locked at all
            this._wakeUpScreenForUser();
            return;
        }

        // The timeout stood still during the suspend
        GLib.source_remove(this._lockTimeoutId);
        this._startLockTimeout((this._lockDueAt - GLib.get_real_time()) / 1000);

        if (this._inputFilterId === 0) {
            const types = [
                Clutter.EventType.KEY_PRESS,
                Clutter.EventType.BUTTON_PRESS,
                Clutter.EventType.TOUCH_BEGIN,
            ];
            this._inputFilterId = Clutter.Event.add_filter(null, event => {
                if (types.includes(event.type()))
                    this._onUserBecameActive();
                return Clutter.EVENT_PROPAGATE;
            });
            // Keys with a grab, such as the power key, do not get to the filter
            this._acceleratorId = global.display.connect('accelerator-activated',
                () => this._onUserBecameActive());
        }

        // Otherwise lit once it is shown
        if (this._lockScreenState === MessageTray.State.SHOWN)
            this._lightUntilInput();
    }

    _lightUntilInput() {
        // The screen may not have gone off yet
        this._cancelFade();
        this._setActive(true);

        this._longLightbox.lightOff();
        this._shortLightbox.lightOff();
        this.emit('wake-up-screen');
    }

    _stopWaitingForInput() {
        this._waitForInput = false;

        if (this._inputFilterId === 0)
            return;

        Clutter.Event.remove_filter(this._inputFilterId);
        this._inputFilterId = 0;
        global.display.disconnect(this._acceleratorId);
        this._acceleratorId = 0;
    }

    _scheduleLock(timeout) {
        if (this._lockTimeoutId !== 0)
            return;

        this._lockScheduledAt = GLib.get_real_time();
        this._lockDueAt = this._lockScheduledAt + timeout * 1000;
        this._startLockTimeout(timeout);
    }

    _startLockTimeout(timeout) {
        this._lockTimeoutId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            timeout,
            () => {
                this._lockTimeoutId = 0;
                this.lock(false);
            });
        GLib.Source.set_name_by_id(this._lockTimeoutId, '[gnome-shell] this.lock');
    }

    // The lock timeout runs on the monotonic clock, which stands still while
    // the system is suspended: after a suspend the wall clock says whether
    // the delay is over. A clock set back locks too.
    _lockIfDue() {
        if (this._lockTimeoutId === 0 || this._isLocked)
            return;

        const now = GLib.get_real_time();
        if (now < this._lockDueAt && now >= this._lockScheduledAt)
            return;

        GLib.source_remove(this._lockTimeoutId);
        this._lockTimeoutId = 0;
        this.lock(false);
    }

    _onStatusChanged(status) {
        if (status !== GnomeSession.PresenceStatus.IDLE)
            return;

        this._maybeCancelDialog();

        if (this._longLightbox.visible) {
            // We're in the process of showing.
            return;
        }

        this._becomeModal();

        if (this._activationTime === 0)
            this._activationTime = GLib.get_monotonic_time();

        const shouldLock = this._settings.get_boolean(LOCK_ENABLED_KEY) && !this._isLocked;

        if (shouldLock) {
            this._scheduleLock(Math.max(
                adjustAnimationTime(STANDARD_FADE_TIME),
                this._settings.get_uint(LOCK_DELAY_KEY) * 1000));
        }

        this._activateFade(this._longLightbox, STANDARD_FADE_TIME);
    }

    _activateFade(lightbox, time) {
        Main.uiGroup.set_child_above_sibling(lightbox, null);
        lightbox.lightOn(time);

        if (this._becameActiveId === 0)
            this._becameActiveId = this.idleMonitor.add_user_active_watch(this._onIdleMonitorActive.bind(this));
    }

    _cancelFade() {
        if (this._fadeTimeoutId === 0)
            return;

        GLib.source_remove(this._fadeTimeoutId);
        this._fadeTimeoutId = 0;
    }

    _onIdleMonitorActive() {
        // Mutter resets the idle time at the end of a suspend, with or without
        // a user
        if (this._waitForInput) {
            this._becameActiveId = 0;
            return;
        }

        this._onUserBecameActive();
    }

    _onUserBecameActive() {
        // This function gets called here when the user becomes active
        // after we activated a lightbox
        // There are two possibilities here:
        // - we're called when already locked; we just go back to the lock screen curtain
        // - we're called because the session is IDLE but before the lightbox
        //   is fully shown; at this point isActive is false, so we just hide
        //   the lightbox, reset the activationTime and go back to the unlocked
        //   desktop
        //   using deactivate() is a little of overkill, but it ensures we
        //   don't forget of some bit like modal, DBus properties or idle watches
        //
        // Note: if the (long) lightbox is shown then we're necessarily
        // active, because we call activate() without animation.

        this.idleMonitor.remove_watch(this._becameActiveId);
        this._becameActiveId = 0;
        this._stopWaitingForInput();

        this._lockIfDue();

        if (this._isLocked) {
            this._longLightbox.lightOff();
            this._shortLightbox.lightOff();
        } else {
            this.deactivate(false);
        }
    }

    _onLongLightbox(lightBox) {
        if (lightBox.active)
            this.activate(false);
    }

    _onShortLightbox(lightBox) {
        if (lightBox.active)
            this._setActive(true);
    }

    showDialog() {
        this._becomeModal();
        this.actor.show();
        this._isGreeter = Main.sessionMode.isGreeter;
        this._isLocked = true;
        this._ensureUnlockDialog(true);
    }

    _showPointer() {
        if (this._cursorVisibleInhibited) {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._cursorTracker.uninhibit_cursor_visibility();
            seat.uninhibit_unfocus();
            this._cursorVisibleInhibited = false;
        }

        this._motionListener.enabled = false;
    }

    _hidePointer() {
        if (!this._cursorVisibleInhibited) {
            const seat = global.stage.context.get_backend().get_default_seat();
            seat.inhibit_unfocus();
            this._cursorTracker.inhibit_cursor_visibility();
            this._cursorVisibleInhibited = true;
        }
    }

    _hidePointerUntilMotion() {
        this._motionListener.enabled = true;
        this._hidePointer();
    }

    _ensureUnlockDialog(allowCancel) {
        if (!this._dialog) {
            const constructor = Main.sessionMode.unlockDialog;
            if (!constructor) {
                // This session mode has no locking capabilities
                this.deactivate(true);
                return false;
            }

            this._dialog = new constructor(this._lockDialogGroup);

            if (!this._dialog.open()) {
                // This is kind of an impossible error: we're already modal
                // by the time we reach this...
                log('Could not open login dialog: failed to acquire grab');
                this.deactivate(true);
                return false;
            }

            this._wakeUpScreenId = this._dialog.connect(
                'wake-up-screen', this._wakeUpScreen.bind(this));

            // Back on the clock, the user changed their mind
            this._dialog.connect('clock-shown', () => (this._afterUnlock = null));
            this._dialog.connect('activate-when-unlocked',
                (dialog, callback) => this.runAfterUnlock(callback));
        }

        this._dialog.allowCancel = allowCancel;
        if (this._isGreeter)
            this._dialog.activate();
        else
            this._dialog.grab_key_focus();
        return true;
    }

    _resetLockScreen(params) {
        // Don't reset the lock screen unless it is completely hidden
        // This prevents the shield going down if the lock-delay timeout
        // fires while the user is dragging (which has the potential
        // to confuse our state)
        if (this._lockScreenState !== MessageTray.State.HIDDEN)
            return;

        this._lockScreenGroup.show();
        this._lockScreenState = MessageTray.State.SHOWING;

        const fadeToBlack = params.fadeToBlack;

        if (params.animateLockScreen) {
            const {reducedMotion} = St.Settings.get();
            const useMotion = reducedMotion !== St.ReducedMotion.REDUCE;

            const easeParams = useMotion
                ? {translation_y: 0}
                : {opacity: 255};

            if (useMotion)
                this.actor.translation_y = -global.screen_height;
            else
                this.actor.opacity = 0;

            this.actor.remove_all_transitions();
            this.actor.ease({
                ...easeParams,
                duration: Overview.ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    this._lockScreenShown({fadeToBlack, animateFade: true});
                },
            });
        } else {
            this.actor.translation_y = 0;
            this.actor.opacity = 255;
            this._lockScreenShown({fadeToBlack, animateFade: false});
        }

        if (this._isGreeter)
            this._dialog.activate();
        else
            this._dialog.grab_key_focus();
    }

    cancelUnlock() {
        this._dialog?.cancelUnlock();
    }

    _lockScreenShown(params) {
        this._hidePointerUntilMotion();
        this.actor.translation_y = 0;

        this._lockScreenState = MessageTray.State.SHOWN;

        if (this._inputFilterId !== 0) {
            // The system was suspended and is back already
            this._lightUntilInput();
        } else if (params.fadeToBlack && params.animateFade) {
            // Take a beat

            this._cancelFade();
            this._fadeTimeoutId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, MANUAL_FADE_TIME, () => {
                this._fadeTimeoutId = 0;
                this._activateFade(this._shortLightbox, MANUAL_FADE_TIME);
            });
            GLib.Source.set_name_by_id(this._fadeTimeoutId, '[gnome-shell] this._activateFade');
        } else {
            if (params.fadeToBlack)
                this._activateFade(this._shortLightbox, 0);

            this._setActive(true);
        }

        this.emit('lock-screen-shown');
    }

    // Something wants to be seen, such as a notification: nobody may be there.
    // Waking up a screen that is not locked yet (the lock delay) would leave
    // it open, so that it gets locked first
    _wakeUpScreen() {
        if (this.active && !this._isLocked && !this._isGreeter &&
            this._lockScreenState !== MessageTray.State.HIDING &&
            this._settings.get_boolean(LOCK_ENABLED_KEY))
            this.lock(false);

        this._wakeUpScreenForUser();
    }

    // Within the lock delay this goes back to the session without unlocking
    _wakeUpScreenForUser() {
        if (!this.active)
            return; // already woken up, or not yet asleep
        this._onUserBecameActive();

        this.emit('wake-up-screen');
    }

    get locked() {
        return this._isLocked;
    }

    get active() {
        return this._isActive;
    }

    get lockScreenShown() {
        return this._lockScreenState === MessageTray.State.SHOWN;
    }

    get activationTime() {
        return this._activationTime;
    }

    deactivate(animate) {
        // block unlock via logind etc. if locked due to parental controls
        if (Main.timeLimitsManager.shouldLockSession) {
            this.lock(false);
            return;
        }

        if (this._dialog)
            this._dialog.finish(() => this._continueDeactivate(animate));
        else
            this._continueDeactivate(animate);
    }

    _continueDeactivate(animate) {
        this._lockScreenState = MessageTray.State.HIDING;

        this._showPointer();

        if (Main.sessionMode.currentMode === 'unlock-dialog')
            Main.sessionMode.popMode('unlock-dialog');

        this.emit('wake-up-screen');

        if (!this._isGreeter) {
            if (this._dialog)
                this._dialog.popModal();

            if (this._grab) {
                Main.popModal(this._grab);
                this._grab = null;
            }

            this._longLightbox.lightOff();
            this._shortLightbox.lightOff();
        }

        // Slide the lock screen out of view at the same speed regardless
        // of how far it has already moved
        const height = global.screen_height;
        const delta = height + this.actor.translation_y;
        const velocity = height / SHIELD_SLIDE_UP_TIME;
        const duration = animate ? delta / velocity : 0;

        // Put the windows back before the lock screen slides away from
        // over them
        this._restoreOverlayWindows();

        const {reducedMotion} = St.Settings.get();
        const useMotion = reducedMotion !== St.ReducedMotion.REDUCE;

        const easeParams = useMotion
            ? {translation_y: -height}
            : {opacity: 0};

        this.actor.remove_all_transitions();
        this.actor.ease({
            ...easeParams,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._lockScreenState = MessageTray.State.HIDDEN;
                this._lockScreenGroup.hide();

                if (this._isGreeter) {
                    // We don't want to "deactivate" any more than
                    // this. In particular, we don't want to drop
                    // the modal, hide ourselves or destroy the dialog
                    // But we do want to set isActive to false, so that
                    // gnome-session will reset the idle counter, and
                    // gnome-settings-daemon will stop blanking the screen
                    this._activationTime = 0;
                    this._setActive(false);
                } else {
                    this._completeDeactivate();
                }
            },
        });
    }

    _completeDeactivate() {
        this._cancelFade();

        if (this._dialog) {
            this._dialog.destroy();
            this._dialog = null;
        }

        this.actor.hide();

        // The next lock starts on the lock screen dialog
        this._showOverlayWindows(false, false);

        if (this._becameActiveId !== 0) {
            this.idleMonitor.remove_watch(this._becameActiveId);
            this._becameActiveId = 0;
        }

        if (this._lockTimeoutId !== 0) {
            GLib.source_remove(this._lockTimeoutId);
            this._lockTimeoutId = 0;
        }

        this._activationTime = 0;
        this._setActive(false);
        this._setLocked(false);
        global.set_runtime_state(LOCKED_STATE_STR, null);

        const afterUnlock = this._afterUnlock;
        this._afterUnlock = null;
        afterUnlock?.();
    }

    /**
     * Runs a callback once the user unlocked the screen, such as opening a
     * notification tapped on the lock screen; asks for the authentication
     * right away. The request is dropped when the lock screen goes back to
     * the clock, or replaced by the next one.
     *
     * @param {Function} callback - what to run after unlocking
     */
    runAfterUnlock(callback) {
        this._afterUnlock = callback;

        if (!this._isLocked) {
            this.deactivate(true);
            return;
        }

        this._ensureUnlockDialog(true);
        this._dialog.activate();
    }

    activate(animate) {
        if (this._activationTime === 0)
            this._activationTime = GLib.get_monotonic_time();

        if (!this._ensureUnlockDialog(true))
            return;

        this.actor.show();

        if (Main.sessionMode.currentMode !== 'unlock-dialog') {
            this._isGreeter = Main.sessionMode.isGreeter;
            if (!this._isGreeter)
                Main.sessionMode.pushMode('unlock-dialog');
        }

        this._resetLockScreen({
            animateLockScreen: animate,
            fadeToBlack: true,
        });
        // We used to set isActive and emit active-changed here,
        // but now we do that from lockScreenShown, which means
        // there is a 0.3 seconds window during which the lock
        // screen is effectively visible and the screen is locked, but
        // the DBus interface reports the screensaver is off.
        // This is because when we emit ActiveChanged(true),
        // gnome-settings-daemon blanks the screen, and we don't want
        // blank during the animation.
        // This is not a problem for the idle fade case, because we
        // activate without animation in that case.
    }

    addCredentialManager(serviceName, credentialManager) {
        if (this._credentialManagers[serviceName])
            return;

        this._credentialManagers[serviceName] = credentialManager;
        credentialManager.connectObject('user-authenticated', () => {
            if (this._isLocked)
                this._activateDialog();
        }, this);
    }

    removeCredentialManager(serviceName) {
        const credentialManager = this._credentialManagers[serviceName];
        if (!credentialManager)
            return;

        credentialManager.disconnectObject(this);
        delete this._credentialManagers[serviceName];
    }

    lock(animate) {
        if (this._lockSettings.get_boolean(DISABLE_LOCK_KEY)) {
            log('Screen lock is locked down, not locking'); // lock, lock - who's there?
            return;
        }

        this._becomeModal();

        // Clear the clipboard - otherwise, its contents may be leaked
        // to unauthorized parties by pasting into the unlock dialog's
        // password entry and unmasking the entry
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, '');
        St.Clipboard.get_default().set_text(St.ClipboardType.PRIMARY, '');

        const userManager = AccountsService.UserManager.get_default();
        const user = userManager.get_user(GLib.get_user_name());

        this.activate(animate);

        const lock = this._isGreeter
            ? true
            : user.get_password_mode() !== AccountsService.UserPasswordMode.NONE;
        this._setLocked(lock);
    }

    // If the previous shell crashed, and gnome-session restarted us, then re-lock
    lockIfWasLocked() {
        if (!this._settings.get_boolean(LOCK_ENABLED_KEY))
            return;
        const wasLocked = global.get_runtime_state('b', LOCKED_STATE_STR);
        if (wasLocked === null)
            return;
        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.lock(false);
            return GLib.SOURCE_REMOVE;
        });
    }
}
