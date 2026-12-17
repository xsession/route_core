import { escapeHtml } from './dom.js';
function separatorOf(path) {
    return /^[A-Za-z]:\\/u.test(path) || (path.includes('\\') && !path.includes('/')) ? '\\' : '/';
}
function join(folder, name) {
    const separator = separatorOf(folder);
    return folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`;
}
function size(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 ** 2)
        return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}
export function attachPathBrowser(root, inputSelector, options = {}) {
    const input = root.querySelector(inputSelector);
    if (!input || input.dataset.pathBrowser)
        return;
    input.dataset.pathBrowser = '1';
    const mode = options.mode || 'file';
    const extensions = options.extensions || [];
    const row = document.createElement('div');
    row.className = 'path-browse-row';
    input.replaceWith(row);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary-button path-browse-button';
    button.textContent = 'Browse…';
    button.title = mode === 'save' ? 'Choose the folder for the new file' : 'Choose a file on this computer';
    row.append(input, button);
    const panel = document.createElement('div');
    panel.className = 'path-browser';
    panel.hidden = true;
    row.after(panel);
    let filtered = extensions.length > 0;
    const fileName = () => input.value.trim().split(/[/\\]/u).pop() || '';
    const show = async (path) => {
        const query = new URLSearchParams({ path, kind: 'file', ext: filtered ? extensions.join(',') : '' });
        let listing;
        try {
            const response = await fetch(`/api/fs?${query.toString()}`, { headers: { Accept: 'application/json' } });
            listing = await response.json();
            if (!response.ok)
                throw new Error(listing.error || `HTTP ${response.status}`);
        }
        catch (error) {
            panel.innerHTML = `<div class="path-browser-error">The folder list is unavailable: ${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
            return;
        }
        const rows = listing.entries.map((entry, index) => `<button type="button" class="path-browser-entry${entry.name === listing.selected ? ' selected' : ''}" data-index="${index}">
        <span class="path-browser-name">${entry.dir ? '📁' : '📄'} ${escapeHtml(entry.name)}</span><span class="path-browser-size">${entry.dir ? '' : size(entry.size)}</span></button>`).join('');
        panel.innerHTML = `
      <div class="path-browser-bar">
        <button type="button" class="secondary-button" data-go="parent" title="Up one folder" ${listing.parent ? '' : 'disabled'}>↑</button>
        <button type="button" class="secondary-button" data-go="home" title="Home folder">⌂</button>
        <select class="form-control path-browser-roots" title="Drives and roots">${listing.roots.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('')}</select>
        <span class="path-browser-path path-field" title="${escapeHtml(listing.path)}">${escapeHtml(listing.path)}</span>
        ${extensions.length ? `<label class="path-browser-filter"><input type="checkbox" ${filtered ? 'checked' : ''}> only ${escapeHtml(extensions.join(', '))}</label>` : ''}
      </div>
      ${listing.error ? `<div class="path-browser-error">${escapeHtml(listing.error)}</div>` : ''}
      <div class="path-browser-list">${rows || `<div class="panel-empty">${filtered ? `No ${escapeHtml(extensions.join(', '))} files here.` : 'Empty folder.'}</div>`}
        ${listing.more ? `<div class="panel-empty">${listing.more} more not listed.</div>` : ''}</div>
      ${mode === 'save' ? '<div class="button-row start"><button type="button" class="primary-button" data-go="here">Use this folder</button></div>' : ''}`;
        const roots = panel.querySelector('.path-browser-roots');
        if (roots) {
            roots.value = listing.roots.find((r) => listing.path.startsWith(r)) || listing.roots[0] || '';
            roots.addEventListener('change', () => void show(roots.value));
        }
        panel.querySelector('[data-go="parent"]')?.addEventListener('click', () => void show(listing.parent));
        panel.querySelector('[data-go="home"]')?.addEventListener('click', () => void show(listing.home));
        panel.querySelector('.path-browser-filter input')?.addEventListener('change', (event) => {
            filtered = event.target.checked;
            void show(listing.path);
        });
        panel.querySelector('[data-go="here"]')?.addEventListener('click', () => {
            input.value = join(listing.path, fileName() || `project${extensions[0] || ''}`);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            panel.hidden = true;
        });
        panel.querySelectorAll('.path-browser-entry').forEach((element) => element.addEventListener('click', () => {
            const entry = listing.entries[Number(element.dataset.index)];
            if (entry.dir) {
                void show(join(listing.path, entry.name));
                return;
            }
            input.value = join(listing.path, entry.name);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            panel.querySelectorAll('.path-browser-entry').forEach((other) => other.classList.remove('selected'));
            element.classList.add('selected');
            if (mode === 'file')
                panel.hidden = true;
        }));
    };
    button.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        if (panel.hidden)
            return;
        const typed = input.value.trim();
        // a new file does not exist yet: list the folder it goes into
        void show(mode === 'save' && typed ? typed.replace(/[/\\][^/\\]*$/u, '') || typed : typed || options.start || '');
    });
}
//# sourceMappingURL=path-browser.js.map