import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

// A parent remembers its first and last visible child, and takes their style
// class away in an idle, which can be after they were destroyed. For that an
// entry's accessible is looked up, and it asks for the entry's text and hint.
// If they are gone, that is a critical warning or a crash, depending on what
// the memory is used for by then, hence the repetitions.

const REPETITIONS = 15;

export var METRICS = {};

async function until(widget, pseudoClass) {
    for (let i = 0; i < 200; i++) {
        if (widget.has_style_pseudo_class(pseudoClass))
            return;
        // eslint-disable-next-line no-await-in-loop
        await Scripting.sleep(10);
    }
    throw new Error(`${widget} did not become ${pseudoClass}`);
}

/**
 * run:
 */
export async function run() {
    Main.overview.hide();
    await Scripting.waitLeisure();

    for (const params of [{}, {hint_text: 'Hint'}]) {
        for (const position of ['first', 'last']) {
            for (let i = 0; i < REPETITIONS; i++) {
                const entry = new St.Entry(params);
                const label = new St.Label({text: 'Label'});
                const box = new St.BoxLayout();
                box.add_child(position === 'first' ? entry : label);
                box.add_child(position === 'first' ? label : entry);
                Main.uiGroup.add_child(box);

                // eslint-disable-next-line no-await-in-loop
                await until(entry, `${position}-child`);

                entry.destroy();
                // eslint-disable-next-line no-await-in-loop
                await until(label, `${position}-child`);
                box.destroy();
            }
        }
    }
}
