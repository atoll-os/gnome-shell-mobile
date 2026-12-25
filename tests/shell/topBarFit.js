/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import MetaTest from 'gi://MetaTest';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that nothing in the top bar of a narrow screen lies on
// something else, also with large text and several workspaces. Where there is no
// room for the workspaces, the clock and the indicators stay, and they come back
// with the room.

export var METRICS = {};

/**
 * run:
 */
export async function run() {
    const monitor = MetaTest.TestMonitor.new(global.context, 360, 780, 60.0);

    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    mutter.set_boolean('dynamic-workspaces', false);
    a11y.set_boolean('always-show-universal-access-status', true);

    await Scripting.waitLeisure();
    Main.overview.hide();

    const {activities, dateMenu, quickSettings, a11y: a11yIcon} = Main.panel.statusArea;
    const failures = [];
    const check = async (what, {scale, workspaces, hasWorkspaces, rtl = false}) => {
        wm.set_int('num-workspaces', workspaces);
        iface.set_double('text-scaling-factor', scale);
        Main.panel.set_text_direction(rtl
            ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
        // New dots grow in half a second
        await Scripting.sleep(1000);

        if (activities.mapped !== hasWorkspaces)
            failures.push(`${what}: the workspaces are ${activities.mapped ? '' : 'not '}shown`);

        const boxes = Object.entries({activities, dateMenu, a11yIcon, quickSettings})
            .filter(([, actor]) => actor.mapped)
            .map(([name, actor]) => {
                const [x] = actor.get_transformed_position();
                return {name, start: Math.round(x), end: Math.round(x + actor.width)};
            })
            .sort((a, b) => a.start - b.start);
        const text = boxes.map(({name, start, end}) => `${name} ${start}-${end}`).join(', ');
        console.log(`${what}: ${text}`);

        if (boxes.length !== (hasWorkspaces ? 4 : 3))
            failures.push(`${what}: something is missing: ${text}`);
        if (boxes[0].start < 0 || boxes.at(-1).end > 360 ||
            boxes.some(({start}, i) => i > 0 && start < boxes[i - 1].end))
            failures.push(`${what}: does not fit: ${text}`);
    };

    await check('One workspace',
        {scale: 1, workspaces: 1, hasWorkspaces: true});
    await check('Large text',
        {scale: 1.5, workspaces: 4, hasWorkspaces: false});
    await check('Large text from right to left',
        {scale: 1.5, workspaces: 4, hasWorkspaces: false, rtl: true});
    await check('Normal text again',
        {scale: 1, workspaces: 2, hasWorkspaces: true});

    // The session mode shows and hides the items too
    await check('Large text again',
        {scale: 1.5, workspaces: 4, hasWorkspaces: false});
    Main.panel._updatePanel();
    await check('After an update of the panel',
        {scale: 1.5, workspaces: 4, hasWorkspaces: false});

    iface.reset('text-scaling-factor');
    monitor.destroy();
    if (failures.length > 0)
        throw new Error(failures.join('\n'));
}
