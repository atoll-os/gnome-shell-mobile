// Test cases for the color of the strip below an app

import 'resource:///org/gnome/shell/ui/environment.js';
import {getEdgeColor, needsLightForeground} from 'resource:///org/gnome/shell/misc/edgeColor.js';

const gray = value => ({red: value, green: value, blue: value});

describe('getEdgeColor()', () => {
    it('is the color of an edge with one color', () => {
        expect(getEdgeColor([gray(30), gray(30), gray(30)])).toEqual(gray(30));
    });

    it('ignores differences nobody sees', () => {
        expect(getEdgeColor([gray(30), gray(32), gray(28)])).toEqual(gray(32));
    });

    it('is null for an edge with more than one color', () => {
        expect(getEdgeColor([gray(30), gray(30), gray(200)])).toBeNull();
        expect(getEdgeColor([gray(30), {red: 30, green: 30, blue: 60}])).toBeNull();
    });

    it('is null without pixels', () => {
        expect(getEdgeColor([])).toBeNull();
    });
});

describe('needsLightForeground()', () => {
    it('is true on dark colors', () => {
        expect(needsLightForeground(gray(0))).toBeTrue();
        expect(needsLightForeground(gray(0x24))).toBeTrue();
        expect(needsLightForeground({red: 0, green: 0, blue: 255})).toBeTrue();
    });

    it('is false on light colors', () => {
        expect(needsLightForeground(gray(0xfa))).toBeFalse();
        expect(needsLightForeground({red: 255, green: 220, blue: 0})).toBeFalse();
    });
});
