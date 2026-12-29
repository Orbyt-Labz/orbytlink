(() => {
  const data = { ...window.orbytCatalog, models: window.orbytModels.models };
  const titles = { skills: 'Skills', tools: 'Tools', workflows: 'Workflows', models: 'AI models' };
  const descriptions = {
    skills: 'Instructions for the way your agent works.',
    tools: 'The right tools for the task.',
    models: 'Compare models, capabilities, and usage prices.',
    workflows: 'Your repeatable work, a few steps away.'
  };
  const notes = window.orbytCatalogView.notes;
  const search = document.querySelector('#catalog-search');
  const category = document.querySelector('#catalog-category');
  const results = document.querySelector('#catalog-results');
  const creator = document.querySelector('#catalog-provider');
  const job = document.querySelector('#catalog-job');
  const status = document.querySelector('#catalog-status');
  let modelPage = 0;
  const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
  let view;
  const state = {};
  function render() {
    const query = search.value.trim().toLowerCase();
    state[view] = { query: search.value, category: category.value, provider: creator.value, job: job.value, status: status.value };
    const items = data[view].filter(item => (!category.value || item.category === category.value) && (view !== 'tools' || ((!job.value || item.jobs.includes(job.value)) && (!status.value || String(item.ready) === status.value))) && (view !== 'models' || !creator.value || item.provider === creator.value) && `${item.name} ${item.category} ${item.description || ''} ${item.id || ''} ${item.provider || ''} ${(item.tags || []).join(' ')} ${view === 'skills' ? item.source : ''}`.toLowerCase().includes(query));
    results.dataset.view = view;
    results.innerHTML = view === 'models' ? window.orbytModelView.render(items, modelPage) : window.orbytCatalogView.render(view, items);
    document.querySelector('#result-count').textContent = `${items.length} of ${data[view].length} ${view}${category.value ? ` · ${category.value}` : ''}`;
    document.querySelector('#empty-state').hidden = items.length > 0;
  }
  function selectView() {
    const page = location.pathname.split('/').pop().replace(/\.html$/, '');
    view = Object.hasOwn(titles, page) ? page : 'skills';
    document.querySelectorAll('.catalog-nav [data-view]').forEach(link => { if (link.dataset.view === view) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
    document.querySelector('#view-title').textContent = titles[view];
    document.querySelector('#view-description').textContent = descriptions[view];
    document.querySelector('#catalog-note').textContent = notes[view];
    document.querySelector('#catalog-note').hidden = !notes[view];
    modelPage = 0;
    document.querySelector('#provider-filter').hidden = view !== 'models';
    document.querySelectorAll('.tools-filter').forEach(field => { field.hidden = view !== 'tools'; });
    job.value = state[view]?.job || '';
    status.value = state[view]?.status || '';
    const priceNote = document.querySelector('#model-price-note');
    priceNote.hidden = view !== 'models';
    priceNote.textContent = `USD · At provider cost, no markup · Updated ${window.orbytModels.updatedAt} · Units shown per rate`;
    creator.value = state[view]?.provider || '';
    search.placeholder = `Search ${titles[view].toLowerCase()}`;
    search.setAttribute('aria-label', `Search ${titles[view].toLowerCase()}`);
    search.value = state[view]?.query || '';
    category.innerHTML = '<option value="">All categories</option>' + [...new Set(data[view].map(item => item.category))].sort().map(name => `<option value="${escape(name)}">${escape(name)}</option>`).join('');
    category.value = state[view]?.category || '';
    document.title = `${titles[view]} · OrbytLink`;
    render();
  }
  Object.keys(titles).forEach(key => { document.querySelector(`#${key}-count`).textContent = data[key].length; });
  creator.innerHTML += [...new Set(data.models.map(item=>item.provider))].sort().map(name=>`<option value="${escape(name)}">${escape(window.orbytModelView.provider(name))}</option>`).join('');
  search.addEventListener('input', () => { modelPage=0; render(); });
  category.addEventListener('change', () => { modelPage=0; render(); });
  creator.addEventListener('change', () => { modelPage=0; render(); });
  [job, status].forEach(field => field.addEventListener('change', render));
  document.querySelector('#clear-filters').addEventListener('click', () => { search.value = ''; category.value = ''; creator.value=''; job.value=''; status.value=''; modelPage=0; render(); search.focus(); });
  results.addEventListener('click', event => {
    const pageButton=event.target.closest('[data-page]');
    if(pageButton){modelPage=Number(pageButton.dataset.page);render();document.querySelector('#catalog').scrollIntoView({block:'start'});return;}
    const button=event.target.closest('.model-open');
    if(button){
      const row=document.getElementById(button.getAttribute('aria-controls'));
      const open=button.getAttribute('aria-expanded') !== 'true';
      if(open&&!row.firstElementChild.innerHTML)row.firstElementChild.innerHTML=window.orbytModelView.detail(data.models.find(model=>model.id===button.dataset.modelId));
      row.hidden=!open;button.setAttribute('aria-expanded',String(open));
    }
  });
  const menu = document.querySelector('#menu');
  const mobileNav = document.querySelector('#mobile-nav');
  function closeMenu() { mobileNav.classList.remove('open'); menu.setAttribute('aria-expanded', 'false'); menu.setAttribute('aria-label', 'Open menu'); }
  menu.addEventListener('click', () => { const open = mobileNav.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); menu.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); });
  mobileNav.addEventListener('click', event => { if (event.target.closest('a')) closeMenu(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && mobileNav.classList.contains('open')) { closeMenu(); menu.focus(); } });
  selectView();
})();
