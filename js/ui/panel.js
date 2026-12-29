import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Config from '../misc/config.js';
import * as CtrlAltTab from './ctrlAltTab.js';
import * as DND from './dnd.js';
import * as PopupMenu from './popupMenu.js';
import * as PanelMenu from './panelMenu.js';
import {QuickSettingsMenu, SystemIndicator} from './quickSettings.js';
import * as Main from './main.js';
import {SizeClass} from './layout.js';
import * as Util from '../misc/util.js';

import * as RemoteAccessStatus from './status/remoteAccess.js';
import * as PowerProfileStatus from './status/powerProfiles.js';
import * as RFKillStatus from './status/rfkill.js';
import * as CameraStatus from './status/camera.js';
import * as VolumeStatus from './status/volume.js';
import * as BrightnessStatus from './status/brightness.js';
import * as SystemStatus from './status/system.js';
import * as LocationStatus from './status/location.js';
import * as NightLightStatus from './status/nightLight.js';
import * as DarkModeStatus from './status/darkMode.js';
import * as DoNotDisturb from './status/doNotDisturb.js';
import * as BacklightStatus from './status/backlight.js';
import * as FlashlightStatus from './status/flashlight.js';
import * as ThunderboltStatus from './status/thunderbolt.js';
import * as AutoRotateStatus from './status/autoRotate.js';
import * as BackgroundAppsStatus from './status/backgroundApps.js';

import {DateMenuButton} from './dateMenu.js';
import {ATIndicator} from './status/accessibility.js';
import {InputSourceIndicator} from './status/keyboard.js';
import {DwellClickIndicator} from './status/dwellClick.js';
import {ScreenRecordingIndicator, ScreenSharingIndicator} from './status/remoteAccess.js';

const BUTTON_DND_ACTIVATION_TIMEOUT = 250;

const INACTIVE_WORKSPACE_DOT_SCALE = 0.75;

const WorkspaceDot = GObject.registerClass({
    Properties: {
        'expansion': GObject.ParamSpec.double('expansion', null, null,
            GObject.ParamFlags.READWRITE,
            0.0, 1.0, 0.0),
        'width-multiplier': GObject.ParamSpec.double(
            'width-multiplier', null, null,
            GObject.ParamFlags.READWRITE,
            1.0, 10.0, 1.0),
    },
}, class WorkspaceDot extends Clutter.Actor {
    constructor(params = {}) {
        super({
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            ...params,
        });

        this._dot = new St.Widget({
            style_class: 'workspace-dot',
            y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            request_mode: Clutter.RequestMode.WIDTH_FOR_HEIGHT,
        });
        this.add_child(this._dot);

        this.connect('notify::width-multiplier', () => this.queue_relayout());
        this.connect('notify::expansion', () => {
            this._updateVisuals();
            this.queue_relayout();
        });
        this._updateVisuals();

        this._destroying = false;
    }

    _updateVisuals() {
        const {expansion} = this;

        this._dot.set({
            opacity: Util.lerp(0.50, 1.0, expansion) * 255,
            scaleX: Util.lerp(INACTIVE_WORKSPACE_DOT_SCALE, 1.0, expansion),
            scaleY: Util.lerp(INACTIVE_WORKSPACE_DOT_SCALE, 1.0, expansion),
        });
    }

    vfunc_get_preferred_width(forHeight) {
        const factor = Util.lerp(1.0, this.widthMultiplier, this.expansion);
        return this._dot.get_preferred_width(forHeight).map(v => Math.round(v * factor));
    }

    vfunc_get_preferred_height(forWidth) {
        return this._dot.get_preferred_height(forWidth);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        box.set_origin(0, 0);
        this._dot.allocate(box);
    }

    scaleIn() {
        this.set({
            scale_x: 0,
            scale_y: 0,
        });

        this.ease({
            duration: 500,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            scale_x: 1.0,
            scale_y: 1.0,
        });
    }

    scaleOutAndDestroy() {
        this._destroying = true;

        this.ease({
            duration: 500,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            scale_x: 0.0,
            scale_y: 0.0,
            onStopped: () => this.destroy(),
        });
    }

    get destroying() {
        return this._destroying;
    }
});

const WorkspaceIndicators = GObject.registerClass(
class WorkspaceIndicators extends St.BoxLayout {
    constructor() {
        super();

        this._workspacesAdjustment = Main.createWorkspacesAdjustment(this);
        this._workspacesAdjustment.connectObject(
            'notify::value', () => this._updateExpansion(),
            'notify::upper', () => this._recalculateDots(),
            this);

        for (let i = 0; i < this._workspacesAdjustment.upper; i++)
            this.insert_child_at_index(new WorkspaceDot(), i);
        this._updateExpansion();
    }

    _getActiveIndicators() {
        return [...this].filter(i => !i.destroying);
    }

    _recalculateDots() {
        const activeIndicators = this._getActiveIndicators();
        const nIndicators = activeIndicators.length;
        const targetIndicators = this._workspacesAdjustment.upper;

        let remaining = Math.abs(nIndicators - targetIndicators);
        while (remaining--) {
            if (nIndicators < targetIndicators) {
                const indicator = new WorkspaceDot();
                this.add_child(indicator);
                indicator.scaleIn();
            } else {
                const indicator = activeIndicators[nIndicators - remaining - 1];
                indicator.scaleOutAndDestroy();
            }
        }

        this._updateExpansion();
    }

    _updateExpansion() {
        const nIndicators = this._getActiveIndicators().length;
        const activeWorkspace = this._workspacesAdjustment.value;

        let widthMultiplier;
        if (nIndicators <= 2)
            widthMultiplier = 3.625;
        else if (nIndicators <= 5)
            widthMultiplier = 3.25;
        else
            widthMultiplier = 2.75;

        this.get_children().forEach((indicator, index) => {
            const distance = Math.abs(index - activeWorkspace);
            indicator.expansion = Math.clamp(1 - distance, 0, 1);
            indicator.widthMultiplier = widthMultiplier;
        });
    }
});

class ActivitiesButton extends PanelMenu.Button {
    static {
        GObject.registerClass(this);

        const bindingPool = this.get_binding_pool();

        bindingPool.install_closure(
            'toggle', Clutter.KEY_Return, Clutter.RELEASE_MASK,
            obj => {
                obj._toggleAction();
                return Clutter.EVENT_STOP;
            });
        bindingPool.install_closure(
            'toggle', Clutter.KEY_space, Clutter.RELEASE_MASK,
            obj => {
                obj._toggleAction();
                return Clutter.EVENT_STOP;
            });
    }

    _init() {
        super._init(0.0, null, true);

        this.set({
            name: 'panelActivities',
            accessible_role: Atk.Role.TOGGLE_BUTTON,
            /* Translators: If there is no suitable word for "Activities"
               in your language, you can use the word for "Overview". */
            accessible_name: _('Activities'),
        });

        this.add_child(new WorkspaceIndicators());

        Main.overview.connectObject('showing',
            () => this.add_style_pseudo_class('checked'),
            this);
        Main.overview.connectObject('hiding',
            () => this.remove_style_pseudo_class('checked'),
            this);

        this._xdndTimeOut = 0;

        this._clickGesture = new Clutter.ClickGesture();
        this._clickGesture.connect('may-recognize', () => Main.overview.shouldToggleByCornerOrButton());
        this._clickGesture.connect('recognize', () => Main.overview.toggle());
        this.add_action(this._clickGesture);
    }

    handleDragOver(source, _actor, _x, _y, _time) {
        if (source !== Main.xdndHandler)
            return DND.DragMotionResult.CONTINUE;

        if (this._xdndTimeOut !== 0)
            GLib.source_remove(this._xdndTimeOut);
        this._xdndTimeOut = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, BUTTON_DND_ACTIVATION_TIMEOUT, () => {
            this._xdndToggleOverview();
        });
        GLib.Source.set_name_by_id(this._xdndTimeOut, '[gnome-shell] this._xdndToggleOverview');

        return DND.DragMotionResult.CONTINUE;
    }

    vfunc_scroll_event(event) {
        return Main.wm.handleWorkspaceScroll(event);
    }

    _toggleAction() {
        if (Main.overview.shouldToggleByCornerOrButton()) {
            Main.overview.toggle();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _xdndToggleOverview() {
        const [x, y] = global.get_pointer();
        const pickedActor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);

        if (pickedActor === this && Main.overview.shouldToggleByCornerOrButton())
            Main.overview.toggle();

        GLib.source_remove(this._xdndTimeOut);
        this._xdndTimeOut = 0;
    }
}

const UnsafeModeIndicator = GObject.registerClass(
class UnsafeModeIndicator extends SystemIndicator {
    _init() {
        super._init();

        this._indicator = this._addIndicator();
        this._indicator.icon_name = 'channel-insecure-symbolic';

        global.context.bind_property('unsafe-mode',
            this._indicator, 'visible',
            GObject.BindingFlags.SYNC_CREATE);
    }
});

/** What becomes of an indicator that has no room beside a hole in the top bar */
const IndicatorRank = {
    // Gives way
    OTHER: 0,
    // Says that somebody listens, watches or follows: moves, but never goes
    PRIVACY: 1,
    // Battery and network: never goes
    ALWAYS: 2,
};

// Between two icons that move together, with the margins of both
const TIGHT_ICON_SPACING = 4;

/**
 * The indicators of the system menu. Where a camera hole is in the middle of the
 * top bar, those that have no room after it go before it, in their order, and
 * the less important ones give way when there is no room either.
 */
const IndicatorsBox = GObject.registerClass(
class IndicatorsBox extends St.BoxLayout {
    constructor(params) {
        super(params);

        this._ranks = new Map();
        this._split = null;
    }

    setRank(indicator, rank) {
        if (indicator)
            this._ranks.set(indicator, rank);
    }

    _getRank(indicator) {
        const isPrivacy = [indicator, ...indicator.get_children()].some(
            a => a.visible && a instanceof St.Widget && a.has_style_class_name('privacy-indicator'));
        return this._ranks.get(indicator) ??
            (isPrivacy ? IndicatorRank.PRIVACY : IndicatorRank.OTHER);
    }

    _getTightSpacing(indicators) {
        const margins = indicators.map(indicator => {
            const icon = indicator.get_children().find(c => c.visible) ?? indicator;
            return icon instanceof St.Widget
                ? icon.get_theme_node().get_horizontal_padding() +
                    icon.margin_left + icon.margin_right : 0;
        });
        return Math.min(this.layout_manager.spacing,
            TIGHT_ICON_SPACING - Math.min(...margins));
    }

    /**
     * Puts the indicators around a hole.
     *
     * @param {number} endRoom - between the hole and the end of this box
     * @param {number} holeWidth - of the hole
     * @param {number} startRoom - before the hole
     * @returns {{startWidth: number, endWidth: number}} what they take
     */
    splitAt(endRoom, holeWidth, startRoom) {
        const shown = this.get_children().filter(c => c.visible).map(actor => ({
            actor,
            width: actor.get_preferred_width(-1)[1],
            rank: this._getRank(actor),
        }));
        const wide = this.layout_manager.spacing;
        const tight = shown.length > 0
            ? this._getTightSpacing(shown.map(i => i.actor)) : wide;
        const getWidth = (items, spacing) => items.reduce(
            (sum, {width}) => sum + width, Math.max(0, items.length - 1) * spacing);
        const makeGroup = (items, room) => {
            const spacing = getWidth(items, wide) <= room ? wide : tight;
            return {items, spacing, width: getWidth(items, spacing)};
        };

        const hidden = [];
        let start, end;
        for (;;) {
            let n = shown.length;
            while (n > 0 && getWidth(shown.slice(n - 1), tight) <= endRoom)
                n--;
            start = makeGroup(shown.slice(0, n), startRoom);
            end = makeGroup(shown.slice(n), endRoom);

            const next = shown.findIndex(({rank}) => rank === IndicatorRank.OTHER);
            if (n === 0 || start.width <= startRoom || next < 0)
                break;
            hidden.push(...shown.splice(next, 1));
        }

        this._split = {start, end, hidden, holeStart: endRoom + holeWidth};
        return {startWidth: start.width, endWidth: end.width};
    }

    unsplit() {
        this._split = null;
    }

    vfunc_get_preferred_width(forHeight) {
        // Less than all of them is possible, see splitAt()
        const [, natural] = super.vfunc_get_preferred_width(forHeight);
        return [0, natural];
    }

    _setHidden(indicator, hidden) {
        // It is its owner who says whether it is visible
        if (hidden && !indicator.has_clip)
            indicator.set_clip(0, 0, 0, 0);
        else if (!hidden && indicator.has_clip)
            indicator.remove_clip();
    }

    vfunc_allocate(box) {
        if (!this._split) {
            this.get_children().forEach(c => this._setHidden(c, false));
            const [, natural] = this.get_preferred_width(-1);
            box.x2 = Math.max(box.x2, box.x1 + natural);
            super.vfunc_allocate(box);
            return;
        }

        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const {start, end, hidden, holeStart} = this._split;

        const place = (actor, fromEnd, width) => {
            const childBox = new Clutter.ActorBox();
            childBox.x1 = rtl ? content.x1 + fromEnd - width : content.x2 - fromEnd;
            childBox.x2 = childBox.x1 + width;
            childBox.y1 = content.y1;
            childBox.y2 = content.y2;
            actor.allocate(childBox);
        };
        const placeGroup = ({items, spacing, width: groupWidth}, groupEnd) => {
            let fromEnd = groupEnd + groupWidth;
            for (const {actor, width} of items) {
                this._setHidden(actor, false);
                place(actor, fromEnd, width);
                fromEnd -= width + spacing;
            }
        };
        placeGroup(start, holeStart);
        placeGroup(end, 0);
        hidden.forEach(({actor}) => {
            this._setHidden(actor, true);
            place(actor, 0, 0);
        });
    }
});


const QuickSettings = GObject.registerClass(
class QuickSettings extends PanelMenu.Button {
    constructor() {
        super(0.0, C_('System menu in the top bar', 'System'), true);

        this._indicators = new IndicatorsBox({
            style_class: 'panel-status-indicators-box',
        });
        this.add_child(this._indicators);

        this.setMenu(new QuickSettingsMenu(this));

        this._setupIndicators().catch(error =>
            logError(error, 'Failed to setup quick settings'));
    }

    async _setupIndicators() {
        if (Config.HAVE_NETWORKMANAGER) {
            /** @type {import('./status/network.js')} */
            const NetworkStatus = await import('./status/network.js');

            this._network = new NetworkStatus.Indicator();
        } else {
            this._network = null;
        }

        if (Config.HAVE_BLUETOOTH) {
            /** @type {import('./status/bluetooth.js')} */
            const BluetoothStatus = await import('./status/bluetooth.js');

            this._bluetooth = new BluetoothStatus.Indicator();
        } else {
            this._bluetooth = null;
        }

        this._system = new SystemStatus.Indicator();
        this._camera = new CameraStatus.Indicator();
        this._volumeOutput = new VolumeStatus.OutputIndicator();
        this._volumeInput = new VolumeStatus.InputIndicator();
        this._brightness = new BrightnessStatus.Indicator();
        this._remoteAccess = new RemoteAccessStatus.RemoteAccessApplet();
        this._location = new LocationStatus.Indicator();
        this._thunderbolt = new ThunderboltStatus.Indicator();
        this._nightLight = new NightLightStatus.Indicator();
        this._darkMode = new DarkModeStatus.Indicator();
        this._doNotDisturb = new DoNotDisturb.Indicator();
        this._backlight = new BacklightStatus.Indicator();
        this._flashlight = new FlashlightStatus.Indicator();
        this._powerProfiles = new PowerProfileStatus.Indicator();
        this._rfkill = new RFKillStatus.Indicator();
        this._autoRotate = new AutoRotateStatus.Indicator();
        this._unsafeMode = new UnsafeModeIndicator();
        this._backgroundApps = new BackgroundAppsStatus.Indicator();

        // add privacy-related indicators before any external indicators
        let pos = 0;
        this._indicators.insert_child_at_index(this._remoteAccess, pos++);
        this._indicators.insert_child_at_index(this._camera, pos++);
        this._indicators.insert_child_at_index(this._volumeInput, pos++);
        this._indicators.insert_child_at_index(this._location, pos++);

        for (const indicator of [this._remoteAccess, this._camera, this._volumeInput, this._location])
            this._indicators.setRank(indicator, IndicatorRank.PRIVACY);
        for (const indicator of [this._network, this._system])
            this._indicators.setRank(indicator, IndicatorRank.ALWAYS);

        // append all other indicators
        this._indicators.add_child(this._brightness);
        this._indicators.add_child(this._thunderbolt);
        this._indicators.add_child(this._nightLight);
        if (this._network)
            this._indicators.add_child(this._network);
        this._indicators.add_child(this._darkMode);
        this._indicators.add_child(this._doNotDisturb);
        this._indicators.add_child(this._backlight);
        this._indicators.add_child(this._flashlight);
        if (this._bluetooth)
            this._indicators.add_child(this._bluetooth);
        this._indicators.add_child(this._rfkill);
        this._indicators.add_child(this._autoRotate);
        this._indicators.add_child(this._volumeOutput);
        this._indicators.add_child(this._unsafeMode);
        this._indicators.add_child(this._powerProfiles);
        this._indicators.add_child(this._system);

        // add our quick settings items before any external ones
        const sibling = this.menu.getFirstItem();
        this._addItemsBefore(this._system.quickSettingsItems,
            sibling, 2);
        this._addItemsBefore(this._volumeOutput.quickSettingsItems,
            sibling, 2);
        this._addItemsBefore(this._volumeInput.quickSettingsItems,
            sibling, 2);
        this._addItemsBefore(this._brightness.quickSettingsItems,
            sibling, 2);

        this._addItemsBefore(this._camera.quickSettingsItems, sibling);
        this._addItemsBefore(this._remoteAccess.quickSettingsItems, sibling);
        this._addItemsBefore(this._thunderbolt.quickSettingsItems, sibling);
        this._addItemsBefore(this._location.quickSettingsItems, sibling);
        if (this._network)
            this._addItemsBefore(this._network.quickSettingsItems, sibling);
        if (this._bluetooth)
            this._addItemsBefore(this._bluetooth.quickSettingsItems, sibling);
        this._addItemsBefore(this._powerProfiles.quickSettingsItems, sibling);
        this._addItemsBefore(this._nightLight.quickSettingsItems, sibling);
        this._addItemsBefore(this._darkMode.quickSettingsItems, sibling);
        this._addItemsBefore(this._doNotDisturb.quickSettingsItems, sibling);
        this._addItemsBefore(this._backlight.quickSettingsItems, sibling);
        this._addItemsBefore(this._flashlight.quickSettingsItems, sibling);
        this._addItemsBefore(this._rfkill.quickSettingsItems, sibling);
        this._addItemsBefore(this._autoRotate.quickSettingsItems, sibling);
        this._addItemsBefore(this._unsafeMode.quickSettingsItems, sibling);

        // append background apps
        this._backgroundApps.quickSettingsItems.forEach(
            item => this.menu.addItem(item, -1));
    }

    /**
     * Puts the indicators around a hole in the top bar.
     *
     * @param {number} endRoom - between the hole and the end of this button
     * @param {number} holeWidth - of the hole
     * @param {number} startRoom - before the hole
     * @returns {{startWidth: number, endWidth: number}} what the button takes
     */
    splitAt(endRoom, holeWidth, startRoom) {
        const padding = this._natHPadding;
        const {startWidth, endWidth} = this._indicators.splitAt(
            endRoom - padding, holeWidth, startRoom - padding);
        return {
            startWidth: startWidth > 0 ? startWidth + padding : 0,
            endWidth: endWidth + padding,
        };
    }

    unsplit() {
        this._indicators.unsplit();
    }

    _addItemsBefore(items, sibling, colSpan = 1) {
        items.forEach(item => this.menu.insertItemBefore(item, sibling, colSpan));
    }

    /**
     * Insert indicator and quick settings items at
     * appropriate positions
     *
     * @param {SystemIndicator} indicator
     * @param {number=} colSpan
     */
    addExternalIndicator(indicator, colSpan = 1) {
        // Insert before first non-privacy indicator if it exists
        let sibling = this._brightness ?? null;
        this._indicators.insert_child_below(indicator, sibling);

        // Insert before background apps if it exists
        sibling = this._backgroundApps?.quickSettingsItems?.at(-1) ?? null;
        this._addItemsBefore(indicator.quickSettingsItems, sibling, colSpan);
    }
});

const PANEL_ITEM_IMPLEMENTATIONS = {
    'activities': ActivitiesButton,
    'quickSettings': QuickSettings,
    'dateMenu': DateMenuButton,
    'a11y': ATIndicator,
    'keyboard': InputSourceIndicator,
    'dwellClick': DwellClickIndicator,
    'screenRecording': ScreenRecordingIndicator,
    'screenSharing': ScreenSharingIndicator,
};

const PANEL_PHONE_ITEM_IMPLEMENTATIONS = {
    'quickSettings': QuickSettings,
    'dateMenu': DateMenuButton,
    'keyboard': InputSourceIndicator, // this has to be there for OSK to work
    'screenRecording': ScreenRecordingIndicator,
    'screenSharing': ScreenSharingIndicator,
};

export class Panel extends St.Widget {
    static {
        GObject.registerClass(this);

        const bindingPool = this.get_binding_pool();

        bindingPool.install_closure(
            'unfocus', Clutter.KEY_Escape, 0,
            () => {
                global.display.focus_default_window(Clutter.CURRENT_TIME);
                return Clutter.EVENT_STOP;
            }
        );
    }

    _init() {
        super._init({
            name: 'panel',
            reactive: true,
        });

        this.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);

        this._sessionStyle = null;
        this._activitiesHidden = false;
        this._activitiesLater = 0;

        this.statusArea = {};

        this.menuManager = new PopupMenu.PopupMenuManager(this);

        this._leftBox = new St.BoxLayout({name: 'panelLeft'});
        this.add_child(this._leftBox);
        this._centerBox = new St.BoxLayout({name: 'panelCenter'});
        this.add_child(this._centerBox);
        this._rightBox = new St.BoxLayout({name: 'panelRight'});
        this.add_child(this._rightBox);

        this._clickGesture = new Clutter.ClickGesture({
            recognize_on_press: true,
        });
        this._clickGesture.connect(
            'recognize', this._onWindowDragGestureRecognize.bind(this));
        this.add_action_full(
            'window-drag', Clutter.EventPhase.TARGET, this._clickGesture);

        Main.overview.connectObject('showing',
            () => this.add_style_pseudo_class('overview'),
            this);
        Main.overview.connectObject('hiding',
            () => this.remove_style_pseudo_class('overview'),
            this);

        this._panGesture = new Clutter.PanGesture({
            pan_axis: Clutter.PanAxis.Y,
            max_n_points: 1,
        });
        this._panGesture.connect('recognize', this._panBegin.bind(this));
        this._panGesture.connect('pan-update', this._panUpdate.bind(this));
        this._panGesture.connect('end', this._panEnd.bind(this));
        this._panGesture.connect('cancel', this._panCancel.bind(this));
        this.add_action(this._panGesture);
        // The window drag recognizes on press: without this it cancels the pull-down on every touch
        this._clickGesture.can_not_cancel(this._panGesture);

        Main.layoutManager.panelBox.add_child(this);
        Main.ctrlAltTabManager.addGroup(this,
            _('Top Bar'), 'shell-focus-top-bar-symbolic',
            {sortGroup: CtrlAltTab.SortGroup.TOP});

        Main.sessionMode.connectObject('updated',
            this._updatePanel.bind(this),
            this);

        global.display.connectObject('workareas-changed',
            () => this.queue_relayout(),
            this);
        Main.layoutManager.cutout.connectObject('changed',
            () => this.queue_relayout(),
            this);
        this._updatePanel();
    }

    _panBegin(gesture) {
        this.statusArea.quickSettings.menu.panelPanBegin(gesture);
    }

    _panUpdate(gesture) {
        const latestDeltaVec = gesture.get_delta();
        const totalDeltaVec = gesture.get_accumulated_delta();
        this.statusArea.quickSettings.menu.panelPanUpdate(gesture,
            latestDeltaVec.get_x(), latestDeltaVec.get_y(), totalDeltaVec.length());
    }

    _panEnd(gesture) {
        this.statusArea.quickSettings.menu.panelPanEnd(gesture);
    }

    _panCancel(gesture) {
        this.statusArea.quickSettings.menu.panelPanCancel(gesture);
    }

    vfunc_get_preferred_width(_forHeight) {
        const primaryMonitor = Main.layoutManager.primaryMonitor;

        if (primaryMonitor)
            return [0, primaryMonitor.width];

        return [0,  0];
    }

    vfunc_get_preferred_height(forWidth) {
        // Covers a camera hole above the windows
        const {top} = Main.layoutManager.cutout.insets;
        return super.vfunc_get_preferred_height(forWidth).map(
            height => Math.max(height, top));
    }

    vfunc_allocate(box) {
        this.set_allocation(box);

        const allocWidth = box.x2 - box.x1;
        const allocHeight = box.y2 - box.y1;

        const [, leftNaturalWidth] = this._leftBox.get_preferred_width(-1);
        const [, centerNaturalWidth] = this._centerBox.get_preferred_width(-1);
        const [, rightNaturalWidth] = this._rightBox.get_preferred_width(-1);

        const centerWidth = centerNaturalWidth;

        // get workspace area and center date entry relative to it
        const monitor = Main.layoutManager.findMonitorForActor(this);
        let centerOffset = 0;
        if (monitor) {
            const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            centerOffset = 2 * (workArea.x - monitor.x) + workArea.width - monitor.width;
        }

        // A camera hole at an end moves the content in, one in the middle keeps
        // both sides off it
        const room = Main.layoutManager.cutout.getTopBarRoom(allocWidth);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        const startInset = rtl ? allocWidth - room.right : room.left;
        const endInset = rtl ? room.left : allocWidth - room.right;

        let rightWidth = rightNaturalWidth;

        const sideWidth = Math.max(0, (allocWidth - centerWidth + centerOffset) / 2);
        let maxLeftWidth = Math.max(0, Math.floor(sideWidth) - startInset);
        let maxRightWidth = Math.max(0, Math.floor(sideWidth) - endInset);

        // With nothing in the center the sides share the whole width. The clock
        // and the indicators come first, the workspaces have to fit beside them
        if (centerWidth === 0) {
            const width = Math.max(0, allocWidth - startInset - endInset);
            maxRightWidth = Math.min(rightNaturalWidth, width);
            maxLeftWidth = width - maxRightWidth;
            if (room.gap) {
                const [gapStart, gapEnd] = rtl
                    ? room.gap.map(x => allocWidth - x).reverse() : room.gap;
                const holeRoom = {
                    start: gapStart - startInset,
                    hole: gapEnd - gapStart,
                    end: allocWidth - endInset - gapEnd,
                };
                rightWidth = this._splitRightBox(holeRoom, leftNaturalWidth, rightNaturalWidth);
                maxRightWidth = rightWidth;
                maxLeftWidth = Math.max(0, Math.min(holeRoom.start, width - rightWidth));
            } else {
                this.statusArea.quickSettings?.unsplit();
            }
        } else {
            this.statusArea.quickSettings?.unsplit();
        }
        this._updateActivitiesFit(leftNaturalWidth, maxLeftWidth);

        const childBox = new Clutter.ActorBox();

        childBox.y1 = 0;
        childBox.y2 = allocHeight;
        if (rtl) {
            childBox.x1 = Math.max(
                allocWidth - startInset - Math.min(maxLeftWidth, leftNaturalWidth),
                0);
            childBox.x2 = allocWidth - startInset;
        } else {
            childBox.x1 = startInset;
            childBox.x2 = startInset + Math.min(maxLeftWidth, leftNaturalWidth);
        }
        this._leftBox.allocate(childBox);

        childBox.x1 = Math.ceil(sideWidth);
        childBox.y1 = 0;
        childBox.x2 = childBox.x1 + centerWidth;
        childBox.y2 = allocHeight;
        this._centerBox.allocate(childBox);

        childBox.y1 = 0;
        childBox.y2 = allocHeight;
        if (rtl) {
            childBox.x1 = endInset;
            childBox.x2 = endInset + Math.min(maxRightWidth, rightWidth);
        } else {
            childBox.x1 = Math.max(
                allocWidth - endInset - Math.min(maxRightWidth, rightWidth),
                0);
            childBox.x2 = allocWidth - endInset;
        }
        this._rightBox.allocate(childBox);
    }

    /**
     * Puts the right side around a hole in the middle of the top bar.
     *
     * @param {{start: number, hole: number, end: number}} room - before the
     * hole, the hole, and after it
     * @param {number} leftWidth - of the left side, as it is
     * @param {number} rightWidth - of the right side, as it is
     * @returns {number} the width of the right side, over the hole if need be
     */
    _splitRightBox(room, leftWidth, rightWidth) {
        const {quickSettings, activities} = this.statusArea;
        if (rightWidth <= room.end || !quickSettings?.visible ||
            quickSettings.container.get_parent() !== this._rightBox) {
            quickSettings?.unsplit();
            return rightWidth;
        }

        // The workspaces give way before any indicator does
        const activitiesBox = activities?.container;
        const clockWidth = activitiesBox?.visible && activitiesBox.get_parent() === this._leftBox
            ? leftWidth - activitiesBox.get_preferred_width(-1)[1] : leftWidth;
        const [, ownWidth] = quickSettings.container.get_preferred_width(-1);
        const othersWidth = rightWidth - ownWidth;

        const {startWidth, endWidth} = quickSettings.splitAt(
            room.end, room.hole, room.start - clockWidth - othersWidth);
        // The padding at the start is after the hole, or before the first
        // indicator in front of it
        if (startWidth + othersWidth === 0)
            return Math.min(room.end, endWidth + quickSettings._natHPadding);
        return Math.min(room.start + room.hole + room.end,
            othersWidth + startWidth + room.hole + room.end);
    }

    /**
     * Leaves the workspaces out where the left side has no room for them, for
     * example on a phone with large text. Without this they push the clock onto
     * the indicators.
     *
     * @param {number} naturalWidth - of the left side, as it is
     * @param {number} maxWidth - the room for it
     */
    _updateActivitiesFit(naturalWidth, maxWidth) {
        const container = this.statusArea.activities?.container;
        if (container?.get_parent() !== this._leftBox)
            return;

        // Not in this session mode
        if (!container.visible && !this._activitiesHidden)
            return;

        const [, activitiesWidth] = container.get_preferred_width(-1);
        const width = this._activitiesHidden
            ? naturalWidth + activitiesWidth : naturalWidth;
        if (width > maxWidth === this._activitiesHidden || this._activitiesLater)
            return;

        // Not from within the allocation
        const laters = global.compositor.get_laters();
        this._activitiesLater = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._activitiesLater = 0;
            this._activitiesHidden = !this._activitiesHidden;
            container.visible = !this._activitiesHidden;
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelActivitiesFit() {
        if (this._activitiesLater) {
            global.compositor.get_laters().remove(this._activitiesLater);
            this._activitiesLater = 0;
        }
        this._activitiesHidden = false;
    }

    _onWindowDragGestureRecognize() {
        if (Main.modalCount > 0)
            return;

        const event = this._clickGesture.get_point_event(0);
        const backend = global.stage.get_context().get_backend();
        const sprite = backend.get_sprite(global.stage, event);

        const coords = this._clickGesture.get_coords_abs();
        const dragWindow = this._getDraggableWindowForPosition(coords.x);

        if (!dragWindow)
            return;

        dragWindow.begin_grab_op(
            Meta.GrabOp.MOVING,
            sprite,
            event.get_time(),
            coords);
    }

    _toggleMenu(indicator) {
        if (!indicator || !indicator.mapped)
            return; // menu not supported by current session mode

        const menu = indicator.menu;
        if (!indicator.reactive)
            return;

        menu.toggle();
        if (menu.isOpen)
            menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }

    _closeMenu(indicator) {
        if (!indicator || !indicator.mapped)
            return; // menu not supported by current session mode

        if (!indicator.reactive)
            return;

        indicator.menu.close();
    }

    toggleCalendar() {
        this._toggleMenu(this.statusArea.dateMenu);
    }

    toggleQuickSettings() {
        this._toggleMenu(this.statusArea.quickSettings);
    }

    closeCalendar() {
        this._closeMenu(this.statusArea.dateMenu);
    }

    closeQuickSettings() {
        this._closeMenu(this.statusArea.quickSettings);
    }

    set boxOpacity(value) {
        const isReactive = value > 0;

        this._leftBox.opacity = value;
        this._leftBox.reactive = isReactive;
        this._centerBox.opacity = value;
        this._centerBox.reactive = isReactive;
        this._rightBox.opacity = value;
        this._rightBox.reactive = isReactive;
    }

    get boxOpacity() {
        return this._leftBox.opacity;
    }

    _updatePanel() {
        const panel = Main.sessionMode.panel;
        this._cancelActivitiesFit();
        this._hideIndicators();
        this._updateBox(panel.left, this._leftBox);
        this._updateBox(panel.center, this._centerBox);
        this._updateBox(panel.right, this._rightBox);

        if (panel.left.includes('dateMenu'))
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.START;
        else if (panel.right.includes('dateMenu'))
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;
        // Default to center if there is no dateMenu
        else
            Main.messageTray.bannerAlignment = Clutter.ActorAlign.CENTER;

        if (this._sessionStyle)
            this.remove_style_class_name(this._sessionStyle);

        this._sessionStyle = Main.sessionMode.panelStyle;
        if (this._sessionStyle)
            this.add_style_class_name(this._sessionStyle);
    }

    _hideIndicators() {
        for (const role in PANEL_ITEM_IMPLEMENTATIONS) {
            const indicator = this.statusArea[role];
            if (!indicator)
                continue;
            indicator.container.hide();
        }
    }

    _ensureIndicator(role) {
        const implementations = Main.layoutManager.size_class === SizeClass.XSMALL
            ? PANEL_PHONE_ITEM_IMPLEMENTATIONS : PANEL_ITEM_IMPLEMENTATIONS;

        let indicator = this.statusArea[role];
        if (!indicator) {
            const constructor = implementations[role];
            if (!constructor) {
                // This icon is not implemented (this is a bug)
                return null;
            }
            indicator = new constructor(this);
            this.statusArea[role] = indicator;
        }
        return indicator;
    }

    _updateBox(elements, box) {
        const nChildren = box.get_n_children();

        for (let i = 0; i < elements.length; i++) {
            const role = elements[i];
            const indicator = this._ensureIndicator(role);
            if (indicator == null)
                continue;

            this._addToPanelBox(role, indicator, i + nChildren, box);
        }
    }

    _addToPanelBox(role, indicator, position, box) {
        const container = indicator.container;
        container.show();
        // Around a camera hole, it is the system menu that is over the hole too
        container.x_expand = role === 'quickSettings';

        const parent = container.get_parent();
        if (parent)
            parent.remove_child(container);


        box.insert_child_at_index(container, position);
        this.statusArea[role] = indicator;
        const destroyId = indicator.connect('destroy', emitter => {
            delete this.statusArea[role];
            emitter.disconnect(destroyId);
        });
        indicator.connect('menu-set', this._onMenuSet.bind(this));
        this._onMenuSet(indicator);
    }

    addToStatusArea(role, indicator, position, box) {
        if (this.statusArea[role])
            throw new Error(`Extension point conflict: there is already a status indicator for role ${role}`);

        if (!(indicator instanceof PanelMenu.Button))
            throw new TypeError('Status indicator must be an instance of PanelMenu.Button');

        position ??= 0;
        const boxes = {
            left: this._leftBox,
            center: this._centerBox,
            right: this._rightBox,
        };
        const boxContainer = boxes[box] || this._rightBox;
        this.statusArea[role] = indicator;
        this._addToPanelBox(role, indicator, position, boxContainer);
        return indicator;
    }

    _onMenuSet(indicator) {
        if (!indicator.menu || indicator.menu._openChangedConnected)
            return;

        this.menuManager.addMenu(indicator.menu);

        indicator.menu._openChangedConnected = true;
        indicator.menu.connectObject('open-state-changed',
            (menu, isOpen) => {
                let boxAlignment;
                if (this._leftBox.contains(indicator.container))
                    boxAlignment = Clutter.ActorAlign.START;
                else if (this._centerBox.contains(indicator.container))
                    boxAlignment = Clutter.ActorAlign.CENTER;
                else if (this._rightBox.contains(indicator.container))
                    boxAlignment = Clutter.ActorAlign.END;

                if (boxAlignment === Main.messageTray.bannerAlignment)
                    Main.messageTray.bannerBlocked = isOpen;
            }, this);
    }

    _getDraggableWindowForPosition(stageX) {
        const workspaceManager = global.workspace_manager;
        const windows = workspaceManager.get_active_workspace()
            .list_windows().filter(w => w.exposed);
        const allWindowsByStacking =
            global.display.sort_windows_by_stacking(windows).reverse();

        return allWindowsByStacking.find(metaWindow => {
            const rect = metaWindow.get_frame_rect();
            return metaWindow.is_on_primary_monitor() &&
                   metaWindow.showing_on_its_workspace() &&
                   metaWindow.get_window_type() !== Meta.WindowType.DESKTOP &&
                   metaWindow.maximized_vertically &&
                   stageX > rect.x && stageX < rect.x + rect.width;
        });
    }
}
