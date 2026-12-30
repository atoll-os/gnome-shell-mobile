/* eslint camelcase: ["error", { properties: "never", allow: ["^script_"] }] */

import Gio from 'gi://Gio';
import MetaTest from 'gi://MetaTest';

import {DragLocation} from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// This script tests that the titles of apps on a phone get the width of their
// column in the app grid, in folders and in the search, and that long titles
// change nothing else about the grid. The apps are in tests/data/app-grid.

export var METRICS = {};

const GAP = 4;

// The longest ones fit with normal text, but not into the width of the icon
const GRID_NAMES = ['Einstellungen', 'Messenger', 'Laufwerke', 'Kontakte',
    'Software', 'Telefon', 'Musik', 'Web', 'Uhren'];
const FOLDER_NAMES = ['Taschenrechner', 'Texteditor', 'Kalender', 'Kamera'];

const id = name => `org.gnome.Shell.Test.${name}.desktop`;

function addFolder() {
    const folder = new Gio.Settings({
        schema_id: 'org.gnome.desktop.app-folders.folder',
        path: '/org/gnome/desktop/app-folders/folders/office/',
    });
    folder.set_string('name', 'Office');
    folder.set_strv('apps', FOLDER_NAMES.map(id));
    new Gio.Settings({schema_id: 'org.gnome.desktop.app-folders'})
        .set_strv('folder-children', ['office']);
}

async function until(what, condition) {
    for (let i = 0; i < 100; i++) {
        if (condition())
            return;
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(100);
    }
    throw new Error(`Waited in vain for ${what}`);
}

const isCut = item => item.icon.label.clutter_text.get_layout().is_ellipsized();

function titleBox({icon}) {
    const [x] = icon.label.get_transformed_position();
    return [x, x + icon.label.width];
}

function checkRow(what, items, failures) {
    for (let i = 1; i < items.length; i++) {
        const [, end] = titleBox(items[i - 1]);
        const [start] = titleBox(items[i]);
        if (Math.abs(start - end - GAP) > 1)
            failures.push(`${what}: ${start - end} between two titles`);
    }
}

function checkGrid(what, grid, columns, failures) {
    const items = grid.getItemsAtPage(0);
    const layout = grid.layout_manager;
    if (layout.columnsPerPage !== columns)
        failures.push(`${what}: ${layout.columnsPerPage} columns`);

    const row = items.slice(0, columns);
    checkRow(what, row, failures);

    const left = row[0].allocation.x1;
    const right = layout.pageWidth - row.at(-1).allocation.x2;
    if (left < 0 || right < 0 || Math.abs(left - right) > columns)
        failures.push(`${what}: ${left} left and ${right} right of the tiles`);

    // An icon that is dragged finds the tile that is under it
    items.forEach((item, i) => {
        const {x1, x2, y1, y2} = item.allocation;
        const y = (y1 + y2) / 2;
        for (const [x, expected] of [
            [x1 + 1, DragLocation.START_EDGE],
            [(x1 + x2) / 2, DragLocation.ON_ICON],
            [x2 - 1, DragLocation.END_EDGE],
        ]) {
            const [page, position, location] = grid.getDropTarget(x, y);
            if (page !== 0 || position !== i || location !== expected)
                failures.push(`${what}: ${x} of tile ${i} is ${position}, ${location}`);
        }
    });
}

function describe(grid) {
    const {iconSize, columnsPerPage, rowsPerPage} = grid.layout_manager;
    const boxes = grid.getItemsAtPage(0).map(({allocation: a}) => [a.x1, a.y1, a.x2, a.y2]);
    return JSON.stringify([iconSize, columnsPerPage, rowsPerPage, grid.nPages, boxes]);
}

/**
 * run:
 */
export async function run() {
    const monitor = MetaTest.TestMonitor.new(global.context, 360, 780, 60.0);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const failures = [];

    addFolder();
    await Scripting.waitLeisure();

    // A phone: with the handset chassis, a small monitor is extra small
    Main.layoutManager._chassisType = 'handset';
    Main.layoutManager._updateSizeClass();
    await Scripting.waitLeisure();

    // The shell starts with the overview
    Main.overview.hide();
    await Scripting.sleep(500);
    Main.overview.showApps();
    const {appDisplay, _searchController: search} = Main.overview._overview.controls;
    await until('the apps', () =>
        GRID_NAMES.every(name => appDisplay._items.has(id(name))) &&
        appDisplay._folderIcons.length === 1 &&
        appDisplay._grid.mapped && appDisplay._grid.layout_manager.pageWidth > 0);
    await Scripting.sleep(1000);

    const appIcon = name => appDisplay._items.get(id(name));
    checkGrid('Grid', appDisplay._grid, 4, failures);
    for (const name of GRID_NAMES) {
        if (isCut(appIcon(name)))
            failures.push(`Grid: ${name} is cut`);
    }

    // The titles do not change the grid, however long they are
    const before = describe(appDisplay._grid);
    for (const title of ['i', 'W'.repeat(40)]) {
        appIcon('Messenger').icon.label.text = title;
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(500);
        const after = describe(appDisplay._grid);
        if (after !== before)
            failures.push(`A title of ${title.length} changes the grid:\n${before}\n${after}`);
    }
    if (!isCut(appIcon('Messenger')))
        failures.push('Grid: 40 letters are not cut');
    appIcon('Messenger').icon.label.text = 'Messenger';

    const [folderIcon] = appDisplay._folderIcons;
    folderIcon.open();
    await Scripting.sleep(1000);
    checkGrid('Folder', folderIcon.view._grid, 3, failures);
    for (const item of folderIcon.view._grid.getItemsAtPage(0)) {
        if (isCut(item))
            failures.push(`Folder: ${item.name} is cut`);
    }
    folderIcon._dialog.popdown();
    await Scripting.sleep(500);

    const descendants = actor => [actor, ...actor.get_children().flatMap(descendants)];
    const results = () => descendants(search._searchResults)
        .filter(actor => actor.mapped && actor.icon?.label);
    Main.overview.searchEntry.set_text('office');
    await until('search results', () => results().length > 0);
    await Scripting.sleep(500);
    if (results().length !== 3)
        failures.push(`Search: ${results().length} results`);
    checkRow('Search', results(), failures);
    const sectionWidth = descendants(search._searchResults)
        .find(actor => actor.mapped && actor.style_class === 'search-section').width;
    const [rowStart] = titleBox(results()[0]);
    const [, rowEnd] = titleBox(results().at(-1));
    if (sectionWidth - (rowEnd - rowStart) > results().length)
        failures.push(`Search: ${rowEnd - rowStart} of ${sectionWidth} used`);
    for (const item of results()) {
        if (isCut(item))
            failures.push(`Search: ${item.icon.label.text} is cut`);
    }
    Main.overview.searchEntry.set_text('');
    await Scripting.sleep(500);

    iface.set_double('text-scaling-factor', 1.5);
    await Scripting.sleep(1000);
    checkGrid('Large text', appDisplay._grid, 4, failures);
    for (const name of ['Kontakte', 'Software', 'Telefon', 'Musik', 'Web', 'Uhren']) {
        if (isCut(appIcon(name)))
            failures.push(`Large text: ${name} is cut`);
    }
    iface.reset('text-scaling-factor');

    Main.overview.hide();
    await Scripting.waitLeisure();
    monitor.destroy();
    if (failures.length > 0)
        throw new Error(failures.join('\n'));
}
