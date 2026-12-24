// The largest difference of a channel that still counts as the same color
const TOLERANCE = 6;

/**
 * The one color of an edge, from a few pixels of it.
 *
 * @param {Array<{red: number, green: number, blue: number}>} pixels - pixels of the edge, 0 to 255
 * @returns {?{red: number, green: number, blue: number}} null if the edge has more than one color
 */
export function getEdgeColor(pixels) {
    if (pixels.length === 0)
        return null;

    for (const channel of ['red', 'green', 'blue']) {
        const values = pixels.map(pixel => pixel[channel]);
        if (Math.max(...values) - Math.min(...values) > TOLERANCE)
            return null;
    }

    const {red, green, blue} = pixels[Math.floor(pixels.length / 2)];
    return {red, green, blue};
}

/**
 * Whether white is easier to see than black on a color, by the contrast ratio of WCAG.
 *
 * @param {{red: number, green: number, blue: number}} color - a color, 0 to 255
 * @returns {boolean}
 */
export function needsLightForeground({red, green, blue}) {
    const [r, g, b] = [red, green, blue].map(value => {
        const v = value / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;

    return 1.05 / (luminance + 0.05) > (luminance + 0.05) / 0.05;
}
