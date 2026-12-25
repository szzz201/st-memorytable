

const STORAGE_KEY = 'memorytable:settings-appearance';

export const PALETTES = {
    blue: { label: '雾蓝', color: '#7399e4' },
    green: { label: '青绿', color: '#54a98c' },
    violet: { label: '鸢紫', color: '#a18add' },
    orange: { label: '暖橙', color: '#d49a60' },
    rose: { label: '玫瑰', color: '#d486a0' },
    graphite: { label: '石墨', color: '#939aa8' },
};

export function readAppearance() {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === null ? { mode: 'host', palette: 'blue' } : JSON.parse(stored);
}

export function applySettingsAppearance() {
    const appearance = readAppearance();
    const dialog = document.getElementById('memorytable_settings_dialog');
    dialog.dataset.colorMode = appearance.mode;
    dialog.style.setProperty('--mt-accent', PALETTES[appearance.palette].color);
    if (appearance.mode === 'host') {
        const [red, green, blue] = getComputedStyle(dialog).backgroundColor.match(/[\d.]+/g).map(Number);
        const brightness = .2126 * red + .7152 * green + .0722 * blue;
        dialog.style.colorScheme = brightness < 128 ? 'dark' : 'light';
    } else {
        dialog.style.colorScheme = appearance.mode;
    }
}

export function getSettingsAppearanceLabel() {
    const { mode, palette } = readAppearance();
    return `${{ host: '跟随酒馆', light: '浅色', dark: '深色' }[mode]} · ${PALETTES[palette].label}`;
}

export function writeAppearance(appearance) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
}
