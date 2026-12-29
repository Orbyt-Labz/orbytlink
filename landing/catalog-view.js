// The skill, tool and workflow lists as HTML. No DOM in here: catalog.js uses it in the browser and
// scripts/build-landing-pages.mjs uses it to put the same lists in the page source.
(() => {
  const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
  const notes = {
    skills: 'These skills are bundled with OrbytLink. Enable them in your workspace to make them available to your agents.',
    tools: 'Ready: sign in or paste a key and it works. Add your own: connect it with your own MCP server, API details or developer app.',
    models: 'Rates shown in USD. Context length, region, service tier, and additional capabilities can change the final price. Open a model for the full published breakdown.',
    workflows: 'These templates ship with OrbytLink. Connect the required apps, review the matched tools and inputs, then enable your workflow.'
  };
  function toolMark(item) {
    const logo = window.orbytLogos[item.name];
    if (logo?.src) return `<img src="${escape(logo.src)}" alt="" width="28" height="28" loading="lazy">`;
    if (logo?.path) return `<svg viewBox="0 0 24 24" aria-hidden="true" style="color:#${escape(logo.hex)}"><path fill="currentColor" d="${escape(logo.path)}"/></svg>`;
    // Capability entries have no brand owner. Use a pictogram, never a fabricated brand or initials.
    const marks = {
      'Research & knowledge':'M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4z M12 6v15 M7 8h2 M15 8h2 M7 12h2 M15 12h2',
      'People & companies':'M8 3h8v18H8z M3 9h5v12H3 M16 9h5v12h-5 M11 7h2 M11 11h2 M11 15h2',
      'Finance & markets':'M3 20h18 M6 16v-4 M12 16V4 M18 16V8 M4 8l5-5 5 3 6-4',
      'Maps, travel & weather':'M12 21s7-6 7-12a7 7 0 0 0-14 0c0 6 7 12 7 12z M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
      'Advertising & creators':'M3 9v6h4l10 4V5L7 9z M7 15l2 6h3 M20 9l2-2 M20 15l2 2',
      'Social & media':'M4 4h16v12h-9l-5 4v-4H4z M8 8h8 M8 12h5',
      'Jobs & developer tools':'M8 7V4h8v3 M3 7h18v14H3z M3 12h18 M10 12v3h4v-3',
      'Search & web data':'M15 15l6 6 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M7 10h6 M10 7v6',
      'AI & content':'M8 3h8v4h4v10h-4v4H8v-4H4V7h4z M9 10h6v4H9z'
    };
    let path=marks[item.category] || 'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h4';
    if (/image/i.test(item.name)) path='M3 3h18v18H3z M3 17l5-5 4 4 4-6 5 7 M9 7a1 1 0 1 1-2 0 1 1 0 0 1 2 0';
    if (/video/i.test(item.name)) path='M3 5h13v14H3z M16 10l5-4v12l-5-4';
    if (/voice|music/i.test(item.name)) path='M4 10v4 M8 6v12 M12 3v18 M16 7v10 M20 10v4';
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  }
  // Sales, campaign and search tools come first; every other group follows by name.
  const first = ['People & companies', 'CRM & support', 'Communication', 'Search & web data', 'Advertising & creators'];
  const rank = (view, group) => view === 'tools' && first.includes(group) ? first.indexOf(group) : first.length;
  function render(view, items) {
    const grouped = Map.groupBy(items, item => item.category);
    if (view === 'tools') for (const entries of grouped.values()) entries.sort((a, b) => b.ready - a.ready);
    return [...grouped].sort(([a],[b]) => rank(view, a) - rank(view, b) || a.localeCompare(b)).map(([group, entries]) => `<section class="catalog-group"><h2>${escape(group)}<span>${entries.length}</span></h2><div class="catalog-grid">${entries.map(item => {
      if (view === 'tools') {
        return `<a class="tool-tile" href="https://app.orbytlink.com/" aria-label="Open workspace for ${escape(item.name)}"><span class="tool-logo">${toolMark(item)}</span><span class="tool-name">${escape(item.name)}</span><span class="tool-status${item.ready ? ' ready' : ''}">${item.ready ? 'Ready' : 'Add your own'}</span>${item.description ? `<span class="tool-about">${escape(item.description)}</span>` : ''}</a>`;
      }
      let detail;
      if (view === 'skills') detail = `<p>${escape(item.description)}</p><p><a href="${escape(item.url)}" target="_blank" rel="noopener noreferrer">Read skill instructions <span class="sr-only">for ${escape(item.name)} (opens in a new tab)</span></a></p>`;
      else detail = `<ol>${item.steps.map(step => `<li><strong>${escape(step.app)}</strong> · ${escape(step.label)}</li>`).join('')}</ol><p><a href="https://app.orbytlink.com/">Open your workspace</a></p>`;
      const subtitle = view === 'skills' ? '' : item.steps.map(step => step.app).join(' → ');
      // The full upstream description stays in the disclosure; the list uses its first sentence.
      const description = item.description?.split(/(?<=\.)\s/)[0] || '';
      return `<details class="catalog-item"><summary><div class="item-copy"><h3 class="item-title">${escape(item.name)}</h3>${description ? `<p class="item-description">${escape(description)}</p>` : ''}${subtitle ? `<p class="item-source">${escape(subtitle)}</p>` : ''}</div><span class="item-toggle" aria-hidden="true">+</span></summary><div class="item-detail">${detail}</div></details>`;
    }).join('')}</div></section>`).join('');
  }
  window.orbytCatalogView = { render, notes };
})();
