(() => {
    'use strict';

    const SERPER_KEY = '94a843b2629f642095e632264dd3428d0ecf21f9';

    const CFG = window.APP_CONFIG || {};
    const HAS_KEYS = Boolean(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
    const HAS_SB = Boolean(HAS_KEYS && window.supabase);
    const sb = HAS_SB ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY) : null;

    const $ = (sel, root = document) => root.querySelector(sel);
    const enc = encodeURIComponent;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));

    const safeUrl = (u) => {
        try {
            const x = new URL(String(u || '').trim());
            return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : '';
        } catch { return ''; }
    };

    const fmtPrice = (p) => (p === null || p === undefined || p === '' || Number.isNaN(Number(p)))
        ? '' : Math.round(Number(p)).toLocaleString('cs-CZ') + ' Kč';

    const OCCASIONS = {
        vanoce: { label: '🎄 Vánoce' },
        narozeniny: { label: '🎂 Narozeniny' },
        svatek: { label: '🌸 Svátek' },
        svatba: { label: '💍 Svatba' },
        jine: { label: '✨ Jiné' },
    };
    const occasionLabel = (k) => (OCCASIONS[k] || OCCASIONS.jine).label;

    const newToken = () => {
        const a = new Uint8Array(18);
        crypto.getRandomValues(a);
        return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
    };

    const errMsg = (err) => {
        const m = String((err && err.message) || err || '');
        if (/Invalid login credentials/i.test(m)) return 'Špatný e-mail nebo heslo.';
        if (/already registered/i.test(m)) return 'Tento e-mail už je zaregistrovaný.';
        if (/Password should be at least/i.test(m)) return 'Heslo musí mít aspoň 8 znaků.';
        if (/permission denied|row-level security/i.test(m)) return 'Databáze odmítla přístup.';
        return m || 'Něco se nepovedlo, zkus to prosím znovu.';
    };

    function toast(text, type = 'info') {
        const el = document.createElement('div');
        el.className = 'toast' + (type === 'error' ? ' error' : '');
        el.textContent = text;
        $('#toasts').appendChild(el);
        setTimeout(() => el.remove(), 4200);
    }

    const state = {
        user: null,
        view: 'home',
        lists: [],
        detail: null,
        shared: null,
        sharedToken: null,
        authMode: 'login',
        darkMode: localStorage.getItem('gift_dark_mode') === 'true',
        search: { q: '', tab: 'all', results: [], webState: '', targetListId: null, activeItem: null },
    };

    const withTimeout = (p, ms = 15000) => Promise.race([
        p,
        new Promise((_, rej) => setTimeout(() => rej(new Error('Server neodpovídá.')), ms)),
    ]);
    const run = async (p) => {
        const { data, error } = await withTimeout(p);
        if (error) throw error;
        return data;
    };

    const summarize = (list, items) => ({
        ...list,
        count: items.length,
        total: items.reduce((s, i) => s + (Number(i.price) || 0), 0),
    });

    const db = {
        async listLists() {
            if (!sb || !state.user) return [];
            const data = await run(sb.from('lists')
                .select('id,name,description,occasion,share_token,created_at,items(price)')
                .eq('user_id', state.user.id)
                .order('created_at', { ascending: false }));
            return data.map(({ items, ...l }) => summarize(l, items || []));
        },
        async createList(obj) {
            if (!sb || !state.user) throw new Error('Musíš se nejdřív přihlásit.');
            return run(sb.from('lists').insert({ ...obj, user_id: state.user.id }).select().single());
        },
        async deleteList(id) {
            if (!sb || !state.user) return;
            await run(sb.from('lists').delete().eq('id', id).eq('user_id', state.user.id));
        },
        async getList(id) {
            if (!sb || !state.user) throw new Error('Musíš se nejdřív přihlásit.');
            const list = await run(sb.from('lists').select('*').eq('id', id).eq('user_id', state.user.id).single());
            const items = await run(sb.from('items').select('*').eq('list_id', id).order('created_at'));
            return { list, items };
        },
        async addItem(listId, item) {
            if (!sb || !state.user) throw new Error('Musíš se nejdřív přihlásit.');
            return run(sb.from('items').insert({ list_id: listId, ...item }).select().single());
        },
        async deleteItem(id) {
            if (!sb || !state.user) return;
            await run(sb.from('items').delete().eq('id', id));
        },
        async setShare(listId, enabled) {
            if (!sb || !state.user) return null;
            const token = enabled ? newToken() : null;
            await run(sb.from('lists').update({ share_token: token }).eq('id', listId).eq('user_id', state.user.id));
            return token;
        },
        async getShared(token) {
            if (!sb) return null;
            return run(sb.rpc('get_shared_list', { p_token: token }));
        },
        async toggleSharedBought(token, itemId) {
            if (!sb) return null;
            return run(sb.rpc('toggle_shared_item_bought', { p_token: token, p_item_id: String(itemId) }));
        },
    };

    async function initAuth() {
        if (!sb) return;
        try {
            const { data } = await sb.auth.getSession();
            state.user = data.session ? data.session.user : null;
        } catch { state.user = null; }

        sb.auth.onAuthStateChange((_event, session) => {
            const next = session ? session.user : null;
            const changed = (next && next.id) !== (state.user && state.user.id);
            state.user = next;
            if (!changed) return;
            setTimeout(async () => {
                renderAuthBox();
                try { state.lists = state.user ? await db.listLists() : []; } catch { state.lists = []; }
                state.detail = null;
                if (state.view === 'detail') state.view = 'home';
                render();
            }, 0);
        });
    }

    function applyTheme() {
        document.body.classList.toggle('dark-theme', state.darkMode);
        const btn = $('#themeToggleBtn');
        if (btn) {
            btn.innerHTML = state.darkMode ? '<i class="fa-solid fa-sun"></i>' : '<i class="fa-solid fa-moon"></i>';
            btn.setAttribute('aria-label', state.darkMode ? 'Přepnout na světlý režim' : 'Přepnout na tmavý režim');
        }
    }

    function renderAuthBox() {
        const box = $('#authBox');
        if (!box) return;
        
        const themeBtnHtml = `<button type="button" id="themeToggleBtn" class="icon-btn" data-action="toggle-theme" title="Přepnout režim"></button>`;
        
        if (state.user) {
            const email = state.user.email || '';
            box.innerHTML = `
                ${themeBtnHtml}
                <div class="user-chip">
                    <div class="avatar" aria-hidden="true">${esc(email.charAt(0).toUpperCase() || '?')}</div>
                    <span class="user-email" title="${esc(email)}">${esc(email)}</span>
                </div>
                <button type="button" class="btn btn-soft btn-sm" data-action="logout">Odhlásit se</button>`;
        } else {
            box.innerHTML = `
                ${themeBtnHtml}
                <button type="button" class="btn btn-soft" data-action="auth-open" data-mode="login">Přihlásit se</button>`;
        }
        applyTheme();
    }

    function authModalHTML() {
        const signup = state.authMode === 'signup';
        return `
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <h2>${signup ? 'Registrace 🎄' : 'Přihlášení 🎁'}</h2>
            <form data-form="auth" novalidate>
                <div class="field">
                    <label for="authEmail">E-mail</label>
                    <input id="authEmail" name="email" type="email" autocomplete="email" required placeholder="jmeno@email.cz">
                </div>
                <div class="field">
                    <label for="authPass">Heslo${signup ? ' <span class="opt">(aspoň 8 znaků)</span>' : ''}</label>
                    <input id="authPass" name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="8">
                </div>
                <p class="form-error" id="authError" role="alert"></p>
                <button type="submit" class="btn btn-primary btn-block">${signup ? 'Vytvořit účet' : 'Přihlásit se'}</button>
            </form>
            <p class="switch">
                <button type="button" class="link-btn" data-action="auth-toggle">${signup ? 'Už máš účet? Přihlas se' : 'Nemáš účet? Zaregistruj se'}</button>
            </p>`;
    }

    function openAuth(mode) {
        if (!sb) {
            toast('Supabase není nastavená v config.js!', 'error');
            return;
        }
        state.authMode = mode === 'signup' ? 'signup' : 'login';
        openModal(authModalHTML());
    }

    async function submitAuth(form) {
        const email = form.elements.email.value.trim();
        const password = form.elements.password.value;
        const errEl = $('#authError');
        errEl.className = 'form-error';
        errEl.textContent = '';
        if (!/^\S+@\S+\.\S+$/.test(email)) { errEl.textContent = 'Zadej platný e-mail.'; return; }
        if (password.length < 8) { errEl.textContent = 'Heslo musí mít aspoň 8 znaků.'; return; }
        const btn = form.querySelector('button[type=submit]');
        btn.disabled = true;
        try {
            if (state.authMode === 'signup') {
                const { data, error } = await withTimeout(sb.auth.signUp({ email, password }));
                if (error) throw error;
                if (!data.session) {
                    errEl.className = 'form-info';
                    errEl.textContent = 'Účet vytvořen. Potvrď e-mail odkazem.';
                    return;
                }
                toast('Účet byl vytvořen 🎄.');
            } else {
                const { error } = await withTimeout(sb.auth.signInWithPassword({ email, password }));
                if (error) throw error;
                toast('Jsi přihlášený 🎁.');
            }
            state.user = (await sb.auth.getSession()).data.session?.user || state.user;
            renderAuthBox();
            closeModal();
            go('home');
        } catch (err) {
            errEl.className = 'form-error';
            errEl.textContent = errMsg(err);
        } finally { btn.disabled = false; }
    }

    let lastFocus = null;
    let pickResolver = null;

    function openModal(html) {
        lastFocus = document.activeElement;
        $('#modalBody').innerHTML = html;
        $('#modal').hidden = false;
        const first = $('#modalBody input, #modalBody select, #modalBody textarea, #modalBody button.pick-item, #modalBody .btn-primary');
        if (first) first.focus();
    }

    function closeModal() {
        const backdrop = $('#modal');
        const body = $('#modalBody');
        if (backdrop) backdrop.hidden = true;
        if (body) body.innerHTML = '';
        if (pickResolver) {
            const r = pickResolver;
            pickResolver = null;
            r(null);
        }
        if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
    }

    function newListModalHTML() {
        const opts = Object.entries(OCCASIONS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
        return `
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <h2>🎄 Nový vánoční seznam</h2>
            <form data-form="newlist">
                <div class="field">
                    <label for="nlOcc">Příležitost</label>
                    <select id="nlOcc" name="occasion">${opts}</select>
                </div>
                <div class="field">
                    <label for="nlName">Název</label>
                    <input id="nlName" name="name" type="text" maxlength="120" required value="" placeholder="např. Vánoční přání 2026 🎁">
                </div>
                <div class="field">
                    <label for="nlDesc">Popis <span class="opt">(nepovinné)</span></label>
                    <input id="nlDesc" name="description" type="text" maxlength="200" placeholder="Pár svátečních slov pro rodinu">
                </div>
                <button type="submit" class="btn btn-primary btn-block">Vytvořit seznam</button>
            </form>`;
    }

    function newItemModalHTML() {
        return `
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <h2>🎁 Přidat dárek pod stromeček</h2>
            <form data-form="newitem">
                <div class="field">
                    <label for="niTitle">Co si přeješ</label>
                    <input id="niTitle" name="title" type="text" maxlength="200" required placeholder="např. LEGO, iPhone, svetr...">
                </div>
                <div class="field">
                    <label for="niUrl">Odkaz <span class="opt">(nepovinné)</span></label>
                    <input id="niUrl" name="url" type="text" placeholder="https://...">
                </div>
                <div class="field">
                    <label for="niPrice">Cena v Kč <span class="opt">(nepovinné)</span></label>
                    <input id="niPrice" name="price" type="text" inputmode="decimal" placeholder="např. 2500">
                </div>
                <div class="field">
                    <label for="niNote">Poznámka <span class="opt">(nepovinné)</span></label>
                    <textarea id="niNote" name="note" maxlength="300" placeholder="velikost, barva, obchod..."></textarea>
                </div>
                <button type="submit" class="btn btn-primary btn-block">Přidat do seznamu</button>
            </form>`;
    }

    async function pickList() {
        try { state.lists = await db.listLists(); } catch { state.lists = []; }
        if (state.search.targetListId) return state.search.targetListId;
        if (state.view === 'detail' && state.detail) return state.detail.list.id;
        if (state.lists.length === 1) return state.lists[0].id;

        return new Promise((resolve) => {
            pickResolver = resolve;
            const items = state.lists.map((l) => `
                <button type="button" class="pick-item" data-action="pick-choose" data-id="${esc(l.id)}">
                    <span>🎄 ${esc(l.name)}</span><small>${l.count} dárků</small>
                </button>`).join('');
            openModal(`
                <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
                <h2>🎁 Do kterého seznamu?</h2>
                ${items ? `<div class="pick-list">${items}</div>` : '<p class="form-info">Zatím nemáš žádný seznam. Vytvoř první:</p>'}
                <form data-form="pick-new">
                    <div class="field">
                        <label for="pnName">Nový seznam</label>
                        <input id="pnName" name="name" type="text" maxlength="120" placeholder="Vánoční přání" required>
                    </div>
                    <button type="submit" class="btn btn-secondary btn-block">Vytvořit a přidat</button>
                </form>`);
        });
    }

    function finishPick(id) {
        const r = pickResolver;
        pickResolver = null;
        closeModal();
        if (r) r(id);
    }

    function updateNav() {
        const active = state.view === 'detail' ? 'lists' : state.view;
        document.querySelectorAll('.nav-pill').forEach((b) => {
            const on = b.dataset.view === active;
            b.classList.toggle('active', on);
            if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
        });
    }

    function render() {
        updateNav();
        const m = $('#main');
        if (!m) return;
        switch (state.view) {
            case 'home': m.innerHTML = homeHTML(); renderHomeSearch(); break;
            case 'lists': m.innerHTML = listsHTML(); break;
            case 'detail': m.innerHTML = detailHTML(); break;
            case 'search': m.innerHTML = searchHTML(); renderResults(); break;
            case 'shared': m.innerHTML = sharedHTML(); break;
        }
    }

    async function go(view) {
        closeModal();
        state.view = view;
        try { state.lists = state.user ? await db.listLists() : []; } catch { state.lists = []; }
        if (state.view === view) { render(); window.scrollTo({ top: 0 }); }
    }

    const plural = (n) => (n === 1 ? 'dárek' : (n >= 2 && n <= 4 ? 'dárky' : 'dárků'));

    function homeSearchBox(withChips) {
        return `
            <div class="home-search-box">
                <h3>vyhledávání dárků</h3>
                <div class="search-bar" role="search">
                    <i class="fa-solid fa-gift" aria-hidden="true"></i>
                    <input type="search" id="homeSearchInput" placeholder="Hledej pod stromeček (LEGO, iPhone, parfémy...)" value="${esc(state.search.q)}" autocomplete="off" aria-label="Hledat dárky">
                </div>
                ${withChips ? `<div class="tabs" style="margin-top: 12px; margin-bottom: 0;">
                    <button type="button" class="tab" data-action="home-cat" data-q="lego">🧱 LEGO</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="iphone">📱 iPhone</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="parfém">✨ Parfémy</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="playstation">🎮 PlayStation</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="tenisky">👟 Tenisky</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="pokémon">🃏 Pokémon</button>
                </div>` : ''}
            </div>`;
    }

    function homeHTML() {
        if (!state.user) {
            return `
                <section class="hero">
                    <div class="eyebrow">🎄 Čarovný čas dárků a přání 🌟</div>
                    <h1>Všechna tvoje přání.<br>Bezpečně pod stromečkem.</h1>
                    <div class="hero-row">
                        <p>Pro zobrazení a vytváření tvých svátečních seznamů se prosím přihlaš.</p>
                        <button type="button" class="btn btn-primary" data-action="auth-open" data-mode="login"><i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i> Přihlásit se</button>
                    </div>
                </section>
                ${homeSearchBox(false)}`;
        }

        const lists = state.lists;
        const items = lists.reduce((s, l) => s + l.count, 0);
        const total = lists.reduce((s, l) => s + l.total, 0);

        return `
            <section class="hero">
                <div class="eyebrow">🎄 Veselé Vánoce a šťastná přání 🌟</div>
                <h1>Všechna tvoje přání.<br>Na jednom svátečním místě.</h1>
                <div class="hero-row">
                    <p>Ukládej si dárky, které by ti udělaly radost, a sdílej je s Ježíškem i rodinou.</p>
                    <button type="button" class="btn btn-primary" data-action="new-list"><i class="fa-solid fa-tree" aria-hidden="true"></i> Vytvořit nový seznam</button>
                </div>
            </section>

            <section class="stats" aria-label="Přehled">
                <button type="button" class="stat" data-action="nav" data-view="lists">
                    <span>moje seznamy</span><strong>${lists.length}</strong>
                </button>
                <button type="button" class="stat" data-action="stat-open-first">
                    <span>🎁 Uložená přání</span><strong>${items}</strong>
                </button>
                <button type="button" class="stat" data-action="stat-open-first">
                    <span>✨ Celková hodnota</span><strong>${esc(fmtPrice(total) || '0 Kč')}</strong>
                </button>
            </section>

            ${homeSearchBox(true)}

            <div class="section-head">
                <h2>moje seznamy</h2>
                <button type="button" class="btn btn-soft" data-action="new-list"><i class="fa-solid fa-plus" aria-hidden="true"></i> Nový seznam</button>
            </div>
            ${lists.length ? `<div class="list-grid">${lists.map(listCardHTML).join('')}</div>` : `
                <div class="state-msg">
                    <p>Zatím nemáš vytvořené žádné sváteční seznamy.</p>
                    <button type="button" class="btn btn-primary" style="margin-top:12px;" data-action="new-list">Vytvořit první seznam</button>
                </div>`}
        `;
    }

    function listsHTML() {
        if (!state.user) {
            return `
                <div class="state-msg" style="background:var(--card); border:1px solid var(--line); border-radius:var(--radius); padding:48px 24px;">
                    <h2>🎄 Pro zobrazení seznamů se přihlaš</h2>
                    <p style="margin:8px 0 16px; color:var(--muted);">Tvoje vánoční seznamy jsou plně soukromé a zobrazí se ti až po přihlášení.</p>
                    <button type="button" class="btn btn-primary" data-action="auth-open" data-mode="login">Přihlásit se</button>
                </div>`;
        }

        const lists = state.lists;
        return `
            <div class="section-head" style="margin-top: 0;">
                <div>
                    <div class="eyebrow">🎄 Sváteční správa</div>
                    <h1>moje seznamy</h1>
                </div>
                <button type="button" class="btn btn-primary" data-action="new-list"><i class="fa-solid fa-tree" aria-hidden="true"></i> Nový seznam</button>
            </div>
            ${lists.length ? `<div class="list-grid">${lists.map(listCardHTML).join('')}</div>` : `
                <div class="state-msg" style="background:var(--card); border:1px solid var(--line); border-radius:var(--radius); padding:48px 24px;">
                    <h2>🎁 Zatím žádné seznamy</h2>
                    <p style="margin:8px 0 16px; color:var(--muted);">Vytvoř si svůj první vánoční seznam a začni do něj sbírat dárky.</p>
                    <button type="button" class="btn btn-primary" data-action="new-list">Vytvořit seznam</button>
                </div>`}
        `;
    }

    function listCardHTML(l) {
        return `
            <div class="list-card">
                <button type="button" class="open-area" data-action="open-list" data-id="${esc(l.id)}" aria-label="Otevřít seznam ${esc(l.name)}"></button>
                <span class="occasion-tag" data-occasion="${esc(l.occasion)}">${esc(occasionLabel(l.occasion))}</span>
                <h3>${esc(l.name)}</h3>
                <p class="desc">${esc(l.description || '')}</p>
                <div class="meta"><span>${l.count} ${plural(l.count)}</span><strong>${esc(fmtPrice(l.total))}</strong></div>
                <button type="button" class="icon-btn danger card-delete" data-action="delete-list" data-id="${esc(l.id)}" aria-label="Smazat seznam ${esc(l.name)}"><i class="fa-solid fa-trash"></i></button>
            </div>`;
    }

    function rowsHTML(items, mode) {
        if (!items.length) {
            return `<div class="paper-empty">🎄 Seznam je zatím prázdný.${mode === 'owner' ? ' Přidej dárek nebo si nějaký vyhledej v záložce Hledat dárky.' : ''}</div>`;
        }
        return `<ul class="rows">${items.map((i, idx) => {
            const img = safeUrl(i.image);
            const href = safeUrl(i.url);
            const bought = Boolean(i.is_bought);
            const itemId = i.id ? String(i.id) : '';

            let actionHTML = '';
            if (mode === 'owner') {
                actionHTML = `
                    ${bought ? '<span style="background:#e7efe9; color:#23382b; font-size:0.8rem; font-weight:700; padding:4px 10px; border-radius:999px; white-space:nowrap;">🎁 Již koupeno</span>' : ''}
                    <button type="button" class="icon-btn danger" data-action="delete-item" data-id="${esc(itemId)}" aria-label="Odstranit ${esc(i.title)}"><i class="fa-solid fa-xmark"></i></button>
                `;
            } else if (mode === 'shared') {
                actionHTML = bought
                    ? `<button type="button" class="btn btn-soft btn-sm" data-action="toggle-bought" data-id="${esc(itemId)}" data-idx="${idx}" style="background:#d1fae5; color:#065f46; border-color:#a7f3d0;"><i class="fa-solid fa-check"></i> Koupeno</button>`
                    : `<button type="button" class="btn btn-secondary btn-sm" data-action="toggle-bought" data-id="${esc(itemId)}" data-idx="${idx}"><i class="fa-regular fa-square"></i> Označit jako koupené</button>`;
            }

            return `
                <li class="row" style="${bought ? 'opacity: 0.72;' : ''}">
                    ${img ? `<img class="row-img" src="${esc(img)}" alt="" loading="lazy">` : '<div class="row-img empty" aria-hidden="true"><i class="fa-solid fa-gift"></i></div>'}
                    <div class="row-main">
                        <div class="row-title" style="${bought ? 'text-decoration: line-through; color: var(--muted);' : ''}">
                            ${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : esc(i.title)}
                        </div>
                        ${i.note ? `<div class="row-note">${esc(i.note)}</div>` : ''}
                    </div>
                    ${i.price !== null && i.price !== undefined && i.price !== '' ? `<div class="row-price">${esc(fmtPrice(i.price))}</div>` : ''}
                    ${actionHTML}
                </li>`;
        }).join('')}</ul>`;
    }

    const shareLink = (token) => location.origin + location.pathname + '?s=' + enc(token);
    const totalOf = (items) => items.reduce((s, i) => s + (Number(i.price) || 0), 0);

    function detailHTML() {
        if (!state.user || !state.detail) {
            return `<div class="state-msg"><h2>🎄 Přístup odepřen</h2><p>Pro zobrazení detailu seznamu se musíš přihlásit.</p></div>`;
        }
        const { list, items } = state.detail;
        const link = list.share_token ? shareLink(list.share_token) : '';
        const shareText = enc('🎄 Ahoj, koukni na můj vánoční dárkový seznam: ' + link);

        const shareBox = list.share_token ? `
            <div class="share-box">
                <label for="shareInput">🎁 Odkaz pro sdílení Ježíškovi a rodině</label>
                <input id="shareInput" type="text" readonly value="${esc(link)}">
                <div style="display:flex; flex-wrap:wrap; gap:6px; width:100%; margin-top:6px;">
                    <button type="button" class="btn btn-secondary btn-sm" data-action="copy-share"><i class="fa-regular fa-copy"></i> Kopírovat</button>
                    <a class="btn btn-sm" style="background:#25d366; color:#fff;" href="https://api.whatsapp.com/send?text=${shareText}" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-whatsapp"></i> WhatsApp</a>
                    <a class="btn btn-sm" style="background:linear-gradient(45deg, #f09433, #e6683c, #dc2743, #cc2366, #bc1888); color:#fff;" href="https://ig.me/m/?text=${shareText}" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-instagram"></i> Instagram</a>
                    <a class="btn btn-sm" style="background:#0084ff; color:#fff;" href="https://m.me/?text=${shareText}" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-facebook-messenger"></i> Messenger</a>
                    <a class="btn btn-sm" style="background:#333; color:#fff;" href="sms:?body=${shareText}"><i class="fa-solid fa-comment-sms"></i> SMS</a>
                    <button type="button" class="btn btn-secondary btn-sm" data-action="unshare" style="color:var(--danger); border-color:#fde8e6;">Zastavit sdílení</button>
                </div>
            </div>` : '';
        return `
            <section class="view">
                <button type="button" class="link-btn" data-action="nav" data-view="lists" style="margin-bottom:16px;"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Zpět na seznamy</button>
                <article class="paper" data-occasion="${esc(list.occasion)}">
                    <header class="paper-head">
                        <div>
                            <span class="occasion-tag" data-occasion="${esc(list.occasion)}">${esc(occasionLabel(list.occasion))}</span>
                            <h1>${esc(list.name)}</h1>
                            ${list.description ? `<p>${esc(list.description)}</p>` : ''}
                        </div>
                        <div class="paper-actions">
                            <button type="button" class="btn btn-secondary" data-action="share"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i> Sdílet</button>
                            <button type="button" class="btn btn-secondary" data-action="search-for-list"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Hledat dárky</button>
                            <button type="button" class="btn btn-primary" data-action="add-own"><i class="fa-solid fa-plus" aria-hidden="true"></i> Přidat dárek</button>
                        </div>
                    </header>
                    ${shareBox}
                    ${rowsHTML(items, 'owner')}
                    ${items.length ? `<div class="paper-total"><span>${items.length} ${plural(items.length)}</span><span>Celkem ${esc(fmtPrice(totalOf(items)))}</span></div>` : ''}
                </article>
            </section>`;
    }

    function sharedHTML() {
        const s = state.shared;
        const top = `<div class="shared-top"><span class="eyebrow">🎄 Sdílený vánoční seznam</span><span class="readonly-note">🎁 Kliknutím označíš ostatním, co už je pro stromeček koupené</span></div>`;
        if (!s || !s.list) {
            return `<section class="view">${top}<div class="state-msg"><h2>Seznam nenalezen</h2><p>Odkaz je neplatný nebo již není sdílený.</p></div></section>`;
        }
        const items = s.items || [];
        return `
            <section class="view">${top}
                <article class="paper" data-occasion="${esc(s.list.occasion)}">
                    <header class="paper-head">
                        <div>
                            <span class="occasion-tag" data-occasion="${esc(s.list.occasion)}">${esc(occasionLabel(s.list.occasion))}</span>
                            <h1>${esc(s.list.name)}</h1>
                            ${s.list.description ? `<p>${esc(s.list.description)}</p>` : ''}
                        </div>
                    </header>
                    ${rowsHTML(items, 'shared')}
                    ${items.length ? `<div class="paper-total"><span>${items.length} ${plural(items.length)}</span><span>Celkem ${esc(fmtPrice(totalOf(items)))}</span></div>` : ''}
                </article>
            </section>`;
    }

    function searchHTML() {
        const t = state.search;
        const targetBanner = t.targetListId && state.lists.length ? (() => {
            const l = state.lists.find((x) => x.id === t.targetListId);
            return l ? `<div class="target-note"><span>🎄 Přidáváš do seznamu: <strong>${esc(l.name)}</strong></span><button type="button" class="text-btn" data-action="clear-target">Zrušit</button></div>` : '';
        })() : '';

        return `
            <section class="view">
                <div class="page-head">
                    <div class="eyebrow">🎄 Živé srovnání dárků</div>
                    <h1>vyhledávání dárků</h1>
                    <p>Zadej cokoliv, co bys chtěl najít – hned prohledáme nabídky českých e-shopů.</p>
                </div>
                ${targetBanner}
                <div class="search-bar" role="search" style="margin-bottom:16px;">
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                    <input type="search" id="searchInput" placeholder="Co chceš najít? (např. LEGO, iPhone, svetr...)" value="${esc(t.q)}" autocomplete="off" aria-label="Hledat dárky">
                    ${t.q ? '<button type="button" class="icon-btn" data-action="search-clear" aria-label="Vymazat hledání"><i class="fa-solid fa-xmark"></i></button>' : ''}
                </div>
                <div id="searchResults" class="results" aria-live="polite"></div>
            </section>`;
    }

    function searchProducts(q) {
        const st = state.search;
        st.q = q;
        st.results = [];
        st.webState = 'loading';
        renderResults();

        const cleanQ = q.trim();
        if (!cleanQ) {
            st.webState = '';
            st.results = [];
            renderResults();
            return;
        }

        fetchWebProducts(cleanQ);
    }

    async function fetchWebProducts(q) {
        const st = state.search;
        const currentQuery = q;

        try {
            const res = await fetch('https://google.serper.dev/shopping', {
                method: 'POST',
                headers: {
                    'X-API-KEY': SERPER_KEY,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ q: q, gl: 'cz', hl: 'cs' })
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (st.q !== currentQuery) return; 

            const items = (data.shopping || []).map((item, idx) => {
                let p = null;
                if (item.price) {
                    const cleanP = String(item.price).replace(/\s/g, '').replace(/[^0-9,.]/g, '').replace(',', '.');
                    p = parseFloat(cleanP) || null;
                }
                return {
                    id: 'web_' + idx,
                    kind: '🌐 Nabídka z e-shopů',
                    title: item.title || q,
                    subtitle: item.source || 'Ověřený obchod',
                    price: p,
                    emoji: '🎁',
                    image: item.imageUrl || '',
                    stores: [
                        { label: '🛒 Koupit v ' + (item.source || 'e-shopu'), url: item.link },
                        { label: '🔍 Zboží.cz', url: 'https://www.zbozi.cz/?q=' + enc(item.title || q) },
                        { label: '🔍 Heureka', url: 'https://www.heureka.cz/?h%5Bfraze%5D=' + enc(item.title || q) }
                    ]
                };
            });
            st.results = items;
            st.webState = 'done';
            renderResults();
        } catch {
            if (st.q !== currentQuery) return;
            st.webState = 'error';
            renderResults();
        }
    }

    function renderHomeSearch() {
        const inp = $('#homeSearchInput');
        if (inp) inp.value = state.search.q;
    }

    function renderResults() {
        const box = $('#searchResults');
        if (!box) return;

        const t = state.search;
        let html = '';

        if (t.webState === 'loading') {
            html += `<div class="state-msg"><i class="fa-solid fa-snowflake fa-spin" style="font-size: 1.5rem; margin-bottom: 8px; color: var(--primary);"></i><p>Ježíšek hledá ty nejlepší nabídky...</p></div>`;
        } else if (t.results.length > 0) {
            html += `<div style="grid-column: 1 / -1; margin-top: 4px;"><h3 style="font-size: 1.1rem; color: var(--primary);">🎄 Výsledky hledání dárků</h3></div>`;
            html += t.results.map((item) => renderCard(item, item.id)).join('');
        } else if (t.q.trim()) {
            html += '<div class="state-msg">Žádné dárky neodpovídají hledání. Zkus zadat jiný výraz.</div>';
        } else {
            html += '<div class="state-msg">Zadej do vyhledávání cokoliv, co bys chtěl najít pod stromeček.</div>';
        }

        box.innerHTML = html;
    }

    function renderCard(item, idKey) {
        return `
            <div class="card">
                <div class="card-img" style="cursor:pointer;" data-action="open-product" data-idkey="${esc(idKey)}">
                    ${item.image ? `<img src="${esc(item.image)}" alt="" loading="lazy">` : `<span style="font-size:2.5rem;">${item.emoji}</span>`}
                </div>
                <div class="card-body">
                    <div class="card-kind">${esc(item.kind)}</div>
                    <div class="card-title" style="cursor:pointer;" data-action="open-product" data-idkey="${esc(idKey)}">${esc(item.title)}</div>
                    ${item.subtitle ? `<div class="card-sub">${esc(item.subtitle)}</div>` : ''}
                    <div class="card-price" style="color:var(--red); font-size:1.1rem;">${esc(fmtPrice(item.price) || 'Cena dle e-shopu')}</div>
                    ${item.stores && item.stores.length ? `
                        <div class="card-stores" style="margin-top:6px;">
                            ${item.stores.map((s) => `<a class="store" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>`).join('')}
                        </div>` : ''}
                    <div class="card-foot" style="margin-top:12px;">
                        <button type="button" class="btn btn-primary btn-sm btn-block" data-action="add-search-item" data-idkey="${esc(idKey)}">+ Přidat do seznamu</button>
                    </div>
                </div>
            </div>`;
    }

    function showProductDetail(item) {
        state.search.activeItem = item;
        const storesHtml = item.stores && item.stores.length ? item.stores.map(s => `
            <a class="btn btn-secondary btn-block" style="margin-bottom:8px; justify-content:space-between;" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">
                <span><i class="fa-solid fa-cart-shopping"></i> ${esc(s.label)}</span>
                <i class="fa-solid fa-arrow-up-right-from-square"></i>
            </a>`).join('') : '<p>Žádné přímé odkazy na e-shopy.</p>';

        openModal(`
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <div style="text-align:center; margin-bottom:16px;">
                ${item.image ? `<img src="${esc(item.image)}" style="max-height:140px; object-fit:contain; margin-bottom:10px;" alt="">` : `<span style="font-size:3rem;">${item.emoji || '🎁'}</span>`}
                <span class="card-kind" style="display:block; margin-top:6px;">${esc(item.kind)}</span>
                <h2 style="margin-top:4px; font-size:1.3rem;">${esc(item.title)}</h2>
                ${item.subtitle ? `<p style="color:var(--muted); font-size:0.9rem;">${esc(item.subtitle)}</p>` : ''}
                <div style="font-size:1.4rem; font-weight:800; color:var(--red); margin: 12px 0;">${esc(fmtPrice(item.price) || 'Cena dle nabídky')}</div>
            </div>
            
            <div style="background:var(--bg); padding:14px; border-radius:10px; margin-bottom:16px;">
                <h4 style="font-size:0.95rem; margin-bottom:6px;"><i class="fa-solid fa-tree" style="color:var(--primary);"></i> Vhodné pod stromeček</h4>
                <p style="font-size:0.88rem; color:var(--muted);">Tento dárek je aktuálně dostupný v českých obchodech.</p>
            </div>

            <h4 style="font-size:0.95rem; margin-bottom:8px;">Kde koupit za nejlepší cenu:</h4>
            ${storesHtml}

            <button type="button" class="btn btn-primary btn-block" style="margin-top:12px;" data-action="add-detail-item">Přidat do mého seznamu</button>
        `);
    }

    document.addEventListener('click', (e) => {
        if (e.target && e.target.id === 'modal') closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
    });

    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;

        if (action === 'nav') {
            const targetView = btn.dataset.view;
            if (history.pushState) {
                history.pushState({}, '', location.pathname);
            }
            state.shared = null;
            state.sharedToken = null;
            await go(targetView);
            if (targetView === 'search') {
                searchProducts(state.search.q);
            }
        } else if (action === 'stat-open-first') {
            if (!state.lists || state.lists.length === 0) {
                toast('🎄 Zatím nemáš žádné seznamy.');
                return;
            }
            const firstListId = state.lists[0].id;
            try {
                state.detail = await db.getList(firstListId);
                state.view = 'detail';
                render();
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'toggle-theme') {
            state.darkMode = !state.darkMode;
            localStorage.setItem('gift_dark_mode', state.darkMode);
            applyTheme();
        } else if (action === 'auth-open') {
            openAuth(btn.dataset.mode);
        } else if (action === 'auth-toggle') {
            state.authMode = state.authMode === 'login' ? 'signup' : 'login';
            openModal(authModalHTML());
        } else if (action === 'logout') {
            if (sb) await sb.auth.signOut();
            state.user = null;
            state.lists = [];
            state.detail = null;
            renderAuthBox();
            toast('Byl jsi odhlášen.');
            go('home');
        } else if (action === 'modal-close') {
            closeModal();
        } else if (action === 'new-list') {
            if (!state.user) { openAuth('login'); return; }
            openModal(newListModalHTML());
        } else if (action === 'open-list') {
            const id = btn.dataset.id;
            try {
                state.detail = await db.getList(id);
                state.view = 'detail';
                render();
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'delete-list') {
            const id = btn.dataset.id;
            if (confirm('Opravdu chceš smazat tento vánoční seznam?')) {
                try {
                    await db.deleteList(id);
                    toast('Seznam byl smazán.');
                    if (state.detail && state.detail.list.id === id) state.detail = null;
                    go(state.view === 'detail' ? 'lists' : state.view);
                } catch (err) { toast(errMsg(err), 'error'); }
            }
        } else if (action === 'add-own') {
            if (!state.user) { openAuth('login'); return; }
            if (!state.detail || !state.detail.list) {
                toast('Nejprve otevři konkrétní seznam.', 'error');
                return;
            }
            openModal(newItemModalHTML());
        } else if (action === 'delete-item') {
            const id = btn.dataset.id;
            try {
                await db.deleteItem(id);
                if (state.detail) {
                    state.detail = await db.getList(state.detail.list.id);
                    render();
                }
                toast('Položka byla odstraněna.');
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'toggle-bought') {
            const idx = parseInt(btn.dataset.idx, 10);
            const targetItem = state.shared && state.shared.items ? state.shared.items[idx] : null;
            const itemId = btn.dataset.id || (targetItem && targetItem.id);

            if (!itemId) {
                toast('Chyba: ID položky chybí.', 'error');
                return;
            }
            if (!state.sharedToken || !state.shared) return;

            btn.disabled = true;
            try {
                const newState = await db.toggleSharedBought(state.sharedToken, itemId);
                if (targetItem) targetItem.is_bought = newState;
                render();
                toast(newState ? '🎁 Dárek byl označen jako koupený.' : 'Označení bylo zrušeno.');
            } catch (err) {
                toast(errMsg(err), 'error');
            } finally {
                btn.disabled = false;
            }
        } else if (action === 'share') {
            if (!state.detail) return;
            const listId = state.detail.list.id;
            const enabled = !state.detail.list.share_token;
            try {
                const token = await db.setShare(listId, enabled);
                state.detail.list.share_token = token;
                render();
                if (token) toast('🎄 Seznam je nyní připraven ke sdílení.');
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'unshare') {
            if (!state.detail) return;
            const listId = state.detail.list.id;
            try {
                await db.setShare(listId, false);
                state.detail.list.share_token = null;
                render();
                toast('Sdílení bylo zrušeno.');
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'copy-share') {
            const inp = $('#shareInput');
            if (!inp) return;
            const textToCopy = inp.value;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(textToCopy).then(() => {
                    toast('🎁 Odkaz byl zkopírován do schránky.');
                }).catch(() => {
                    fallbackCopy(inp, textToCopy);
                });
            } else {
                fallbackCopy(inp, textToCopy);
            }
        } else if (action === 'search-for-list') {
            if (state.detail && state.detail.list) {
                state.search.targetListId = state.detail.list.id;
            }
            await go('search');
            searchProducts('');
        } else if (action === 'search-clear') {
            state.search.q = '';
            state.search.results = [];
            render();
            searchProducts('');
        } else if (action === 'clear-target') {
            state.search.targetListId = null;
            render();
        } else if (action === 'pick-choose') {
            const id = btn.dataset.id;
            finishPick(id);
        } else if (action === 'home-cat') {
            const q = btn.dataset.q;
            state.search.q = q;
            state.search.targetListId = null;
            await go('search');
            searchProducts(q);
        } else if (action === 'open-product') {
            const idKey = btn.dataset.idkey;
            const item = state.search.results.find(i => i.id === idKey);
            if (item) showProductDetail(item);
        } else if (action === 'add-search-item' || action === 'add-detail-item') {
            if (!state.user) { openAuth('login'); return; }
            let item = null;
            if (btn.dataset.idkey) {
                item = state.search.results.find(i => i.id === btn.dataset.idkey);
            } else if (state.search.activeItem) {
                item = state.search.activeItem;
            }
            if (!item) return;

            const listId = await pickList();
            if (!listId) return;
            try {
                const firstStoreUrl = item.stores && item.stores[0] ? item.stores[0].url : '';
                await db.addItem(listId, {
                    title: item.title,
                    url: firstStoreUrl,
                    price: item.price,
                    image: item.image || '',
                    note: item.subtitle || '',
                });
                closeModal();
                toast(`🎄 Položka „${item.title}“ byla přidána pod stromeček!`);
                state.search.targetListId = null;
            } catch (err) { toast(errMsg(err), 'error'); }
        }
    });

    function fallbackCopy(inputElement, text) {
        try {
            inputElement.select();
            inputElement.setSelectionRange(0, 99999);
            const successful = document.execCommand('copy');
            if (successful) {
                toast('🎁 Odkaz byl zkopírován do schránky.');
            } else {
                toast('Kopírování selhalo. Zkopíruj odkaz ručně.', 'error');
            }
        } catch {
            toast('Kopírování není v tomto prohlížeči podporováno.', 'error');
        }
    }

    document.addEventListener('submit', async (e) => {
        const form = e.target;
        const kind = form.dataset.form;
        if (!kind) return;
        e.preventDefault();

        const submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;

        try {
            if (kind === 'auth') {
                await submitAuth(form);
            } else if (kind === 'newlist') {
                const name = form.elements.name.value.trim();
                const description = form.elements.description.value.trim();
                const occasion = form.elements.occasion.value;
                if (!name) return;
                const list = await db.createList({ name, description, occasion });
                closeModal();
                toast('🎄 Seznam byl úspěšně vytvořen.');
                state.detail = await db.getList(list.id);
                state.view = 'detail';
                render();
            } else if (kind === 'newitem') {
                const title = form.elements.title.value.trim();
                const url = form.elements.url.value.trim();
                const rawPrice = String(form.elements.price.value || '').replace(/\s/g, '').replace(',', '.');
                const price = rawPrice && !Number.isNaN(Number(rawPrice)) ? Number(rawPrice) : null;
                const note = form.elements.note.value.trim();
                if (!title) {
                    toast('Zadej prosím název dárku.', 'error');
                    return;
                }
                if (!state.detail || !state.detail.list) {
                    closeModal();
                    toast('Chyba: není vybraný žádný seznam.', 'error');
                    return;
                }
                await db.addItem(state.detail.list.id, { title, url, price, note });
                state.detail = await db.getList(state.detail.list.id);
                closeModal();
                render();
                toast('🎁 Dárek byl přidán do seznamu.');
            } else if (kind === 'pick-new') {
                const name = form.elements.name.value.trim();
                if (!name) return;
                const list = await db.createList({ name, description: '', occasion: 'vanoce' });
                finishPick(list.id);
            }
        } catch (err) {
            closeModal();
            toast(errMsg(err), 'error');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    let searchTimer = null;

    document.addEventListener('input', (e) => {
        const inp = e.target;
        if (inp.id === 'searchInput') {
            const q = inp.value;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                searchProducts(q);
            }, 400);
        } else if (inp.id === 'homeSearchInput') {
            const q = inp.value;
            state.search.q = q;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(async () => {
                await go('search');
                searchProducts(q);
                const mainInp = $('#searchInput');
                if (mainInp) {
                    mainInp.focus();
                    mainInp.setSelectionRange(q.length, q.length);
                }
            }, 350);
        }
    });

    function initSnow() {
        const container = $('#snowContainer');
        if (!container) return;
        const count = 15;
        for (let i = 0; i < count; i++) {
            const flake = document.createElement('div');
            flake.className = 'snowflake';
            flake.innerHTML = '❄';
            flake.style.left = `${Math.random() * 100}vw`;
            flake.style.fontSize = `${0.7 + Math.random() * 0.8}rem`;
            flake.style.animationDuration = `${5 + Math.random() * 7}s`;
            flake.style.animationDelay = `${Math.random() * 5}s`;
            container.appendChild(flake);
        }
    }

    async function init() {
        initSnow();
        await initAuth();
        renderAuthBox();

        const params = new URLSearchParams(location.search);
        const token = params.get('s');
        if (token) {
            state.sharedToken = token;
            try {
                const shared = await db.getShared(token);
                state.shared = shared;
                state.view = 'shared';
                render();
                return;
            } catch {
                state.shared = null;
                state.view = 'shared';
                render();
                return;
            }
        }

        await go('home');
        searchProducts('');
    }

    init();
})();