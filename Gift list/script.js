/* ===== NASTAVENÍ SUPABASE (Project Settings -> API) ===== */
const SUPABASE_URL = 'https://TVUJ-PROJEKT.supabase.co';
const SUPABASE_KEY = 'TVUJ-ANON-PUBLIC-KEY';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

/* ===== KLÍČ K SERPERU (serper.dev -> API keys) – hledání v tisících e-shopů ===== */
const SERPER_KEY = '94a843b2629f642095e632264dd3428d0ecf21f9';
(() => {
    'use strict';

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

    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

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
        if (/permission denied|row-level security/i.test(m)) return 'Databáze odmítla přístup. Spusť supabase.sql v Supabase SQL Editoru.';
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
        view: 'home', // home | lists | detail | search | shared
        lists: [],
        detail: null,
        shared: null,
        authMode: 'login',
        search: { q: '', tab: 'all', results: [], web: null, webState: '', targetListId: null },
    };

    /* Všechna volání databáze mají časový limit, aby se aplikace nikdy nezasekla navždy. */
    const withTimeout = (p, ms = 15000) => Promise.race([
        p,
        new Promise((_, rej) => setTimeout(() => rej(new Error('Server neodpovídá, zkus to prosím znovu.')), ms)),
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
    };

    /* OPRAVA ZASEKÁVÁNÍ: uvnitř onAuthStateChange se NESMÍ volat další Supabase dotazy přímo
       (vzniká deadlock a pak se zasekne úplně všechno). Proto se práce odloží přes setTimeout
       a spouští se jen při skutečné změně uživatele (ne při každém obnovení tokenu). */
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

    function renderAuthBox() {
        const box = $('#authBox');
        if (!box) return;
        if (state.user) {
            const email = state.user.email || '';
            box.innerHTML = `
                <div class="user-chip">
                    <div class="avatar" aria-hidden="true">${esc(email.charAt(0).toUpperCase() || '?')}</div>
                    <span class="user-email" title="${esc(email)}">${esc(email)}</span>
                </div>
                <button type="button" class="btn btn-soft btn-sm" data-action="logout">Odhlásit se</button>`;
        } else {
            box.innerHTML = '<button type="button" class="btn btn-soft" data-action="auth-open" data-mode="login">Přihlásit se</button>';
        }
    }

    function authModalHTML() {
        const signup = state.authMode === 'signup';
        return `
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <h2>${signup ? 'Registrace' : 'Přihlášení'}</h2>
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
                toast('Účet byl vytvořen.');
            } else {
                const { error } = await withTimeout(sb.auth.signInWithPassword({ email, password }));
                if (error) throw error;
                toast('Jsi přihlášený.');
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
            <h2>Nový seznam</h2>
            <form data-form="newlist">
                <div class="field">
                    <label for="nlOcc">Příležitost</label>
                    <select id="nlOcc" name="occasion">${opts}</select>
                </div>
                <div class="field">
                    <label for="nlName">Název</label>
                    <input id="nlName" name="name" type="text" maxlength="120" required value="" placeholder="např. Vánoční přání 2026">
                </div>
                <div class="field">
                    <label for="nlDesc">Popis <span class="opt">(nepovinné)</span></label>
                    <input id="nlDesc" name="description" type="text" maxlength="200" placeholder="Pár slov pro rodinu">
                </div>
                <button type="submit" class="btn btn-primary btn-block">Vytvořit seznam</button>
            </form>`;
    }

    function newItemModalHTML() {
        return `
            <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
            <h2>Přidat vlastní věc</h2>
            <form data-form="newitem">
                <div class="field">
                    <label for="niTitle">Co si přeješ</label>
                    <input id="niTitle" name="title" type="text" maxlength="200" required placeholder="např. Nike boty, Lego...">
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
                    <textarea id="niNote" name="note" maxlength="300" placeholder="velikost, barva..."></textarea>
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
                    <span>${esc(l.name)}</span><small>${l.count} věcí</small>
                </button>`).join('');
            openModal(`
                <button type="button" class="icon-btn modal-close" data-action="modal-close" aria-label="Zavřít"><i class="fa-solid fa-xmark"></i></button>
                <h2>Do kterého seznamu?</h2>
                ${items ? `<div class="pick-list">${items}</div>` : '<p class="form-info">Zatím nemáš žádný seznam. Vytvoř první:</p>'}
                <form data-form="pick-new">
                    <div class="field">
                        <label for="pnName">Nový seznam</label>
                        <input id="pnName" name="name" type="text" maxlength="120" placeholder="Můj seznam" required>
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

    const plural = (n) => (n === 1 ? 'věc' : (n >= 2 && n <= 4 ? 'věci' : 'věcí'));

    function homeSearchBox(withChips) {
        return `
            <div class="home-search-box">
                <h3>🎁 Rychlé hledání dárků</h3>
                <div class="search-bar" role="search">
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                    <input type="search" id="homeSearchInput" placeholder="Hledej Lego, iPhone, Jordan, PlayStation, knihy..." value="${esc(state.search.q)}" autocomplete="off" aria-label="Hledat dárky">
                </div>
                ${withChips ? `<div class="tabs" style="margin-top: 12px; margin-bottom: 0;">
                    <button type="button" class="tab" data-action="home-cat" data-q="lego">LEGO</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="iphone">iPhone</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="jordan">Jordan / Nike</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="playstation">PlayStation</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="gymbeam">GymBeam</button>
                    <button type="button" class="tab" data-action="home-cat" data-q="pokemon">Pokémon</button>
                </div>` : ''}
            </div>`;
    }

    function homeHTML() {
        if (!state.user) {
            return `
                <section class="hero">
                    <div class="eyebrow">Vítej v GiftList 🎄</div>
                    <h1>Všechna tvoje přání.<br>Na jednom místě.</h1>
                    <div class="hero-row">
                        <p>Pro zobrazení a vytváření tvých soukromých seznamů se prosím přihlaš.</p>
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
                <div class="eyebrow">Vítej v GiftList 🎄</div>
                <h1>Všechna tvoje přání.<br>Na jednom místě.</h1>
                <div class="hero-row">
                    <p>Ukládej si věci, které by ti udělaly radost, a sdílej je s ostatními.</p>
                    <button type="button" class="btn btn-primary" data-action="new-list"><i class="fa-solid fa-plus" aria-hidden="true"></i> Vytvořit nový seznam</button>
                </div>
            </section>

            <section class="stats" aria-label="Přehled">
                <div class="stat"><span>Moje seznamy</span><strong>${lists.length}</strong></div>
                <div class="stat"><span>Uložená přání</span><strong>${items}</strong></div>
                <div class="stat"><span>Celková hodnota</span><strong>${esc(fmtPrice(total) || '0 Kč')}</strong></div>
            </section>

            ${homeSearchBox(true)}

            <div class="section-head">
                <h2>Moje seznamy</h2>
                <button type="button" class="btn btn-soft" data-action="new-list"><i class="fa-solid fa-plus" aria-hidden="true"></i> Nový seznam</button>
            </div>
            ${lists.length ? `<div class="list-grid">${lists.map(listCardHTML).join('')}</div>` : `
                <div class="state-msg">
                    <p>Zatím nemáš vytvořené žádné seznamy.</p>
                    <button type="button" class="btn btn-primary" style="margin-top:12px;" data-action="new-list">Vytvořit první seznam</button>
                </div>`}
        `;
    }

    function listsHTML() {
        if (!state.user) {
            return `
                <div class="state-msg" style="background:var(--card); border:1px solid var(--line); border-radius:var(--radius); padding:48px 24px;">
                    <h2>Pro zobrazení seznamů se přihlaš</h2>
                    <p style="margin:8px 0 16px; color:var(--muted);">Tvoje seznamy jsou plně soukromé a zobrazí se ti až po přihlášení.</p>
                    <button type="button" class="btn btn-primary" data-action="auth-open" data-mode="login">Přihlásit se</button>
                </div>`;
        }

        const lists = state.lists;
        return `
            <div class="section-head" style="margin-top: 0;">
                <div>
                    <div class="eyebrow">Správa seznamů</div>
                    <h1>Moje seznamy přání</h1>
                </div>
                <button type="button" class="btn btn-primary" data-action="new-list"><i class="fa-solid fa-plus" aria-hidden="true"></i> Nový seznam</button>
            </div>
            ${lists.length ? `<div class="list-grid">${lists.map(listCardHTML).join('')}</div>` : `
                <div class="state-msg" style="background:var(--card); border:1px solid var(--line); border-radius:var(--radius); padding:48px 24px;">
                    <h2>Zatím žádné seznamy</h2>
                    <p style="margin:8px 0 16px; color:var(--muted);">Vytvoř si svůj první dárkový seznam a začni do něj přidávat věci.</p>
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

    function rowsHTML(items, editable) {
        if (!items.length) {
            return `<div class="paper-empty">Seznam je zatím prázdný.${editable ? ' Přidej vlastní věc nebo něco vyhledej v záložce Hledat dárky.' : ''}</div>`;
        }
        return `<ul class="rows">${items.map((i) => {
            const img = safeUrl(i.image);
            const href = safeUrl(i.url);
            return `
                <li class="row">
                    ${img ? `<img class="row-img" src="${esc(img)}" alt="" loading="lazy">` : '<div class="row-img empty" aria-hidden="true"><i class="fa-solid fa-gift"></i></div>'}
                    <div class="row-main">
                        <div class="row-title">${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : esc(i.title)}</div>
                        ${i.note ? `<div class="row-note">${esc(i.note)}</div>` : ''}
                    </div>
                    ${i.price !== null && i.price !== undefined && i.price !== '' ? `<div class="row-price">${esc(fmtPrice(i.price))}</div>` : ''}
                    ${editable ? `<button type="button" class="icon-btn danger" data-action="delete-item" data-id="${esc(i.id)}" aria-label="Odstranit ${esc(i.title)}"><i class="fa-solid fa-xmark"></i></button>` : ''}
                </li>`;
        }).join('')}</ul>`;
    }

    const shareLink = (token) => location.origin + location.pathname + '?s=' + enc(token);
    const totalOf = (items) => items.reduce((s, i) => s + (Number(i.price) || 0), 0);

    function detailHTML() {
        if (!state.user || !state.detail) {
            return `<div class="state-msg"><h2>Přístup odepřen</h2><p>Pro zobrazení detailu seznamu se musíš přihlásit.</p></div>`;
        }
        const { list, items } = state.detail;
        const shareBox = list.share_token ? `
            <div class="share-box">
                <label for="shareInput">Odkaz pro sdílení rodině a přátelům</label>
                <input id="shareInput" type="text" readonly value="${esc(shareLink(list.share_token))}">
                <button type="button" class="btn btn-secondary btn-sm" data-action="copy-share">Kopírovat</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="unshare">Přestat sdílet</button>
                <p class="hint">Kdo má tento odkaz, může si seznam prohlížet.</p>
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
                            <button type="button" class="btn btn-primary" data-action="add-own"><i class="fa-solid fa-plus" aria-hidden="true"></i> Přidat věc</button>
                        </div>
                    </header>
                    ${shareBox}
                    ${rowsHTML(items, true)}
                    ${items.length ? `<div class="paper-total"><span>${items.length} ${plural(items.length)}</span><span>Celkem ${esc(fmtPrice(totalOf(items)))}</span></div>` : ''}
                </article>
            </section>`;
    }

    function sharedHTML() {
        const s = state.shared;
        const top = `<div class="shared-top"><span class="eyebrow">Sdílený seznam</span><a class="btn btn-soft btn-sm" href="${esc(location.pathname)}">Vytvořit vlastní seznam</a></div>`;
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
                        <div class="readonly-note">Režim pro čtení</div>
                    </header>
                    ${rowsHTML(items, false)}
                    ${items.length ? `<div class="paper-total"><span>${items.length} ${plural(items.length)}</span><span>Celkem ${esc(fmtPrice(totalOf(items)))}</span></div>` : ''}
                </article>
            </section>`;
    }

    /* ===================== KATALOG DÁRKŮ ===================== */
    const SEARCH_TABS = {
        all: { label: 'Vše' },
        goods: { label: 'Elektronika & Hry' },
        toys: { label: 'Lego & Hračky' },
        fashion: { label: 'Oblečení & Boty' },
        sport: { label: 'Sport & Fitness' },
        books: { label: 'Knihy' },
    };

    const SHOP = {
        Zb: (q) => 'https://www.zbozi.cz/?q=' + enc(q),
        A: (q) => 'https://www.alza.cz/search.htm?exps=' + enc(q),
        H: (q) => 'https://www.heureka.cz/?h%5Bfraze%5D=' + enc(q),
        Z: (q) => 'https://www.zalando.cz/katalog/?q=' + enc(q),
        K: (q) => 'https://www.knihydobrovsky.cz/hledat?q=' + enc(q),
        G: (q) => 'https://gymbeam.cz/catalogsearch/result/?q=' + enc(q),
    };
    const SHOPN = { A: 'Alza', H: 'Heureka', Z: 'Zalando', K: 'Knihy Dobrovský', G: 'GymBeam' };

    // [záložka, druh, název, popis, cena Kč (orientační), emoji, hledaný výraz, obchod, klíčová slova]
    const RAW = [
        ['goods','Elektronika','Apple iPhone 16','128 GB, chytrý telefon',20000,'📱','iPhone 16','A','apple telefon mobil'],
        ['goods','Elektronika','Apple iPhone 15','128 GB, chytrý telefon',16000,'📱','iPhone 15','A','apple telefon mobil'],
        ['goods','Elektronika','Samsung Galaxy S25','Vlajková loď Samsungu',21000,'📱','Samsung Galaxy S25','A','telefon mobil galaxy'],
        ['goods','Elektronika','Samsung Galaxy A56','Telefon střední třídy',9500,'📱','Samsung Galaxy A56','A','telefon mobil galaxy'],
        ['goods','Elektronika','Samsung Galaxy S24 FE','Telefon s výkonem vlajkovky',14000,'📱','Samsung Galaxy S24 FE','A','telefon mobil galaxy'],
        ['goods','Elektronika','Apple AirPods Pro 2','Bezdrátová sluchátka',6000,'🎧','AirPods Pro 2','A','sluchatka apple'],
        ['goods','Elektronika','Sony WH-1000XM5','Sluchátka s potlačením hluku',7500,'🎧','Sony WH-1000XM5','A','sluchatka'],
        ['goods','Elektronika','Apple Watch SE','Chytré hodinky',6500,'⌚','Apple Watch SE','A','hodinky apple'],
        ['goods','Elektronika','Samsung Galaxy Watch','Chytré hodinky',5500,'⌚','Samsung Galaxy Watch','A','hodinky galaxy'],
        ['goods','Elektronika','Apple iPad 10,9"','Tablet pro školu i zábavu',9500,'📲','iPad','A','tablet apple'],
        ['goods','Elektronika','Samsung Galaxy Tab S9 FE','Tablet Samsung',9000,'📲','Samsung Galaxy Tab S9 FE','A','tablet galaxy'],
        ['goods','Elektronika','Xiaomi Pad 6','Tablet Xiaomi',7000,'📲','Xiaomi Pad 6','A','tablet'],
        ['goods','Hry','PlayStation 5 Slim','Herní konzole',13000,'🎮','PlayStation 5','A','ps5 konzole playstation'],
        ['goods','Hry','PS5 ovladač DualSense','Bezdrátový ovladač',1800,'🎮','DualSense','A','ps5 ovladac playstation'],
        ['goods','Hry','Grand Theft Auto VI (GTA 6)','Hra na PS5 / Xbox',1800,'🎮','GTA 6','A','hra gta ps5 playstation xbox'],
        ['goods','Hry','EA Sports FC 26','Fotbal na PS5',1500,'🎮','EA Sports FC 26','A','fifa fotbal hra ps5 playstation'],
        ['goods','Hry','Call of Duty','Střílečka na PS5',1500,'🎮','Call of Duty PS5','A','hra ps5 playstation'],
        ['goods','Hry','Nintendo Switch 2','Herní konzole',13000,'🎮','Nintendo Switch 2','A','konzole'],
        ['goods','Hry','Mario Kart','Hra na Nintendo Switch',1500,'🎮','Mario Kart Switch','A','hra nintendo'],
        ['goods','Hry','Xbox Series X','Herní konzole',14000,'🎮','Xbox Series X','A','konzole'],
        ['goods','Hry','Meta Quest 3S','Brýle pro virtuální realitu',9000,'🥽','Meta Quest 3S','A','vr bryle'],
        ['goods','Domácnost','Dyson V15 Detect','Bezdrátový tyčový vysavač',16000,'🧹','Dyson vysavač','A','vysavac domacnost dyson'],
        ['goods','Domácnost','Roborock','Robotický vysavač',9000,'🧹','Roborock','A','vysavac robotický domacnost'],
        ['goods','Domácnost','Xiaomi tyčový vysavač','Bezdrátový vysavač',4000,'🧹','Xiaomi vysavač','A','vysavac domacnost'],
        ['toys','Lego','LEGO Star Wars','Stavebnice pro fanoušky',2000,'🧱','LEGO Star Wars','A','lego stavebnice'],
        ['toys','Lego','LEGO Technic','Technické modely aut',2500,'🧱','LEGO Technic','A','lego stavebnice auto'],
        ['toys','Lego','LEGO Icons – bonsaj a květiny','Pro dospělé',1000,'🧱','LEGO Icons Bonsai','A','lego stavebnice'],
        ['toys','Lego','LEGO Harry Potter','Stavebnice Bradavic',2000,'🧱','LEGO Harry Potter','A','lego stavebnice'],
        ['toys','Lego','LEGO Speed Champions','Sportovní auta',500,'🧱','LEGO Speed Champions','A','lego auto'],
        ['toys','Lego','LEGO City','Města a dopravní prostředky',1000,'🧱','LEGO City','A','lego stavebnice'],
        ['toys','Sběratelské','Pokémon TCG – Elite Trainer Box','Karetní hra',1500,'⚡','Pokémon Elite Trainer Box','A','pokemon karty'],
        ['toys','Sběratelské','Pokémon TCG – booster','Balíček karet',150,'⚡','Pokémon booster','A','pokemon karty'],
        ['toys','Hračky','Pokémon plyšák Pikachu','Plyšová hračka',500,'⚡','Pokémon plyš Pikachu','A','pokemon plysak hracky'],
        ['toys','Figurky','Funko Pop!','Sběratelské figurky',400,'🦸','Funko Pop','H','figurky hracky'],
        ['toys','Figurky','Akční figurky Marvel','Superhrdinové',700,'🦸','Marvel figurka','H','figurky hracky'],
        ['toys','Hračky','Plyšové hračky','Hebké plyšáky',400,'🧸','plyšák','H','hracky'],
        ['toys','Hračky','Společenské hry','Dixit, Carcassonne a další',900,'🎲','společenská hra','H','hracky deskovka'],
        ['toys','Hračky','Hot Wheels','Hrací autíčka',150,'🚗','Hot Wheels','A','hracky auta'],
        ['fashion','Oblečení & Boty','Nike Air Force 1','Klasické tenisky',3500,'👟','Nike Air Force 1','Z','boty tenisky nike'],
        ['fashion','Oblečení & Boty','Nike Dunk Low','Tenisky',3200,'👟','Nike Dunk Low','Z','boty tenisky nike'],
        ['fashion','Oblečení & Boty','Air Jordan 1','Legendární tenisky Jordan',4500,'👟','Air Jordan 1','Z','boty tenisky jordan'],
        ['fashion','Oblečení & Boty','Jordan mikina','Oblečení Jordan',2500,'🧥','Jordan mikina','Z','jordan oblečení'],
        ['fashion','Oblečení & Boty','Adidas Samba','Tenisky',2800,'👟','adidas Samba','Z','boty tenisky adidas'],
        ['fashion','Oblečení & Boty','Adidas Gazelle','Tenisky',2700,'👟','adidas Gazelle','Z','boty tenisky adidas'],
        ['fashion','Oblečení & Boty','Nike Tech Fleece','Mikina a tepláky',3500,'🧥','Nike Tech Fleece','Z','mikina teplaky obleceni'],
        ['fashion','Oblečení & Boty','Adidas mikina','Pohodlná mikina',1800,'🧥','adidas mikina','Z','obleceni'],
        ['fashion','Oblečení & Boty','Under Armour mikina','Sportovní mikina',1500,'🧥','Under Armour mikina','Z','obleceni'],
        ['fashion','Oblečení & Boty','Kšiltovka','Nike, Adidas, New Era',600,'🧢','kšiltovka','Z','obleceni'],
        ['fashion','Oblečení & Boty','Zimní bunda','Teplá bunda',3500,'🧣','zimní bunda','Z','obleceni'],
        ['sport','Fitness','GymBeam Protein','Syrovátkový protein',900,'💪','protein','G','vyziva gymbeam'],
        ['sport','Fitness','GymBeam Kreatin','Doplněk stravy',500,'💪','kreatin','G','vyziva gymbeam'],
        ['sport','Fitness','GymBeam shaker a doplňky','Do posilovny',300,'💪','shaker','G','gymbeam'],
        ['sport','Fitness','Sada činek','Domácí posilování',2000,'🏋️','činky','A','posilovani'],
        ['sport','Fitness','Podložka na cvičení','Jóga a cvičení',500,'🧘','podložka na cvičení','A','joga'],
        ['sport','Sport','Nike Pegasus','Běžecké boty',3500,'🏃','Nike Pegasus','Z','boty beh'],
        ['sport','Sport','Fotbalový míč','Do zápasu i na hřiště',700,'⚽','fotbalový míč','A','fotbal'],
        ['sport','Sport','Under Armour batoh','Sportovní batoh a tašky',1300,'🎒','Under Armour batoh','Z','taska'],
        ['sport','Sport','Garmin Forerunner','Sportovní hodinky',6000,'⌚','Garmin Forerunner','A','hodinky beh'],
        ['books','Knihy','Harry Potter','Kniha',500,'📚','Harry Potter','K','kniha'],
        ['books','Knihy','Atomové návyky','James Clear',380,'📚','Atomové návyky','K','kniha rozvoj'],
        ['books','Knihy','Pán prstenů','Fantasy klasika',450,'📚','Pán prstenů','K','kniha hobit fantasy'],
        ['books','Knihy','Minecraft knihy','Pro hráče',300,'📚','Minecraft','K','kniha hry'],
        ['books','Knihy','Deník malého poseroutky','Pro děti',300,'📚','Deník malého poseroutky','K','kniha deti'],
        ['books','Knihy','Agatha Christie','Detektivky',300,'📚','Agatha Christie','K','kniha detektivka'],
        ['books','Knihy','Kuchařky','Recepty',500,'📚','kuchařka','K','kniha'],
        ['books','Knihy','Manga','One Piece, Naruto',250,'📚','manga','K','kniha komiks'],
        ['books','Knihy','Komiksy','Marvel, Batman',400,'📚','komiks','K','kniha'],
        ['other','Poukázky','Dárkový poukaz Alza','Univerzální poukaz',1000,'🎟️','dárkový poukaz','A','poukazka poukaz'],
        ['other','Poukázky','Dárkový poukaz Zalando','Oblečení a boty',1000,'🎟️','dárkový poukaz','Z','poukazka poukaz obleceni'],
        ['other','Poukázky','Dárkový poukaz Knihy Dobrovský','Pro čtenáře',500,'🎟️','dárkový poukaz','K','poukazka poukaz knihy'],
        ['other','Poukázky','Dárkový poukaz GymBeam','Pro sportovce',1000,'🎟️','dárkový poukaz','G','poukazka poukaz fitness'],
        ['other','Domácnost','Kávovar De\'Longhi','Pro milovníky kávy',6000,'☕','De\'Longhi kávovar','A','kavovar domacnost'],
        ['other','Domácnost','Vonné svíčky a difuzér','Útulný domov',500,'🕯️','vonná svíčka','H','domacnost'],
        ['other','Domácnost','Plyšová deka','Na zimní večery',700,'🛏️','plyšová deka','H','domacnost'],
    ];

    const CATALOG = RAW.map(([cat, kind, title, subtitle, price, em, q, sh, kw]) => {
        const stores = [{ label: 'Zboží.cz', url: SHOP.Zb(q) }, { label: SHOPN[sh], url: SHOP[sh](q) }];
        return { cat, kind, title, subtitle, price, em, url: stores[0].url, stores, kw: norm([title, subtitle, kind, kw].join(' ')) };
    });

    /* ===== Vyhledávání v e-shopech (Google Shopping přes Serper) – klíč dej do config.js jako SERPER_KEY ===== */
    const WEB = { cache: new Map(), timer: null };
    const parsePrice = (p) => {
        const m = String(p || '').replace(/[\s\u00a0]/g, '').replace(/\.(?=\d{3})/g, '').match(/\d+/);
        return m ? Number(m[0]) : null;
    };

    function webSearch(q) {
        const st = state.search;
        clearTimeout(WEB.timer);
        const key = q.trim();
        if (!CFG.SERPER_KEY || key.length < 3) { st.web = null; st.webState = ''; return; }
        if (WEB.cache.has(key)) { st.web = WEB.cache.get(key); st.webState = 'ok'; return; }
        st.web = null; st.webState = 'loading';
        WEB.timer = setTimeout(async () => {
            try {
                const r = await withTimeout(fetch('https://google.serper.dev/shopping', {
                    method: 'POST',
                    headers: { 'X-API-KEY': CFG.SERPER_KEY, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ q: key, gl: 'cz', hl: 'cs', num: 40 }),
                }));
                if (!r.ok) throw new Error('Serper ' + r.status);
                const d = await r.json();
                const items = (d.shopping || []).map((p) => ({
                    kind: p.source || 'E-shop', title: p.title, price: parsePrice(p.price), priceTxt: p.price,
                    image: p.imageUrl, url: p.link,
                }));
                WEB.cache.set(key, items);
                if (state.search.q.trim() === key) { state.search.web = items; state.search.webState = 'ok'; }
            } catch (e) {
                console.error(e);
                if (state.search.q.trim() === key) state.search.webState = 'error';
            }
            if (state.view === 'search') renderResults();
        }, 800);
    }

    function searchHTML() {
        const t = state.search;
        const tabs = Object.entries(SEARCH_TABS).map(([k, v]) => `
            <button type="button" class="tab${t.tab === k ? ' active' : ''}" data-action="search-tab" data-tab="${esc(k)}">${esc(v.label)}</button>`).join('');
        const targetBanner = t.targetListId && state.lists.length ? (() => {
            const l = state.lists.find((x) => x.id === t.targetListId);
            return l ? `<div class="target-note"><span>Přidáváš do seznamu: <strong>${esc(l.name)}</strong></span><button type="button" class="text-btn" data-action="clear-target">Zrušit</button></div>` : '';
        })() : '';

        return `
            <section class="view">
                <div class="page-head">
                    <div class="eyebrow">Katalog dárků</div>
                    <h1>Hledat dárky</h1>
                    <p>Vyhledávej reálné dárky (Lego, iPhone, oblečení, PlayStation...) a přidávej je do seznamu.</p>
                </div>
                ${targetBanner}
                <div class="search-bar" role="search">
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                    <input type="search" id="searchInput" placeholder="Co by ti udělalo radost? (např. Jordan, Pokémon, GTA 6...)" value="${esc(t.q)}" autocomplete="off" aria-label="Hledat dárky">
                    ${t.q ? '<button type="button" class="icon-btn" data-action="search-clear" aria-label="Vymazat hledání"><i class="fa-solid fa-xmark"></i></button>' : ''}
                </div>
                <div class="tabs" role="tablist">${tabs}</div>
                <div id="searchResults" class="results" aria-live="polite"></div>
            </section>`;
    }

    function searchProducts(q, tab) {
        const st = state.search;
        st.q = q; st.tab = tab;
        const words = norm(q).split(/\s+/).filter(Boolean);
        st.results = CATALOG.filter((p) => (tab === 'all' || p.cat === tab) && words.every((w) => p.kw.includes(w)));
        webSearch(q);
        renderResults();
    }

    function renderHomeSearch() {
        const inp = $('#homeSearchInput');
        if (inp) inp.value = state.search.q;
    }

    const cardHTML = (item, idx, action, local) => `
        <div class="card">
            <div class="card-img">
                ${local ? `<span style="font-size:3.2rem" aria-hidden="true">${item.em}</span>`
                : (safeUrl(item.image) ? `<img src="${esc(safeUrl(item.image))}" alt="" loading="lazy">` : '<i class="fa-solid fa-gift" style="font-size:2rem; color:var(--muted)"></i>')}
            </div>
            <div class="card-body">
                <div class="card-kind">${esc(item.kind)}</div>
                <div class="card-title">${esc(item.title)}</div>
                ${local && item.subtitle ? `<div class="card-sub">${esc(item.subtitle)}</div>` : ''}
                <div class="card-price">${local ? esc('cca ' + fmtPrice(item.price)) : esc(item.priceTxt || fmtPrice(item.price) || 'Cena neuvedena')}</div>
                <div class="card-stores">
                    ${local ? item.stores.map((s) => `<a class="store" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>`).join('')
                    : (safeUrl(item.url) ? `<a class="store" href="${esc(safeUrl(item.url))}" target="_blank" rel="noopener noreferrer">Otevřít</a>` : '')}
                </div>
                <div class="card-foot">
                    <button type="button" class="btn btn-primary btn-sm btn-block" data-action="${action}" data-idx="${idx}">+ Přidat do seznamu</button>
                </div>
            </div>
        </div>`;

    function renderResults() {
        const box = $('#searchResults');
        if (!box) return;
        const t = state.search;
        const q = t.q.trim();
        const full = (html) => `<div style="grid-column:1/-1">${html}</div>`;
        let html = '';

        if (q) html += full(`<a class="btn btn-secondary btn-sm" href="${esc(SHOP.Zb(q))}" target="_blank" rel="noopener noreferrer">🔎 Hledat „${esc(q)}“ na Zboží.cz</a>`);

        html += t.results.length
            ? t.results.map((item, i) => cardHTML(item, i, 'add-search-item', true)).join('')
            : '<div class="state-msg">V katalogu nic nenalezeno. Zkus např. <em>iPhone</em>, <em>Lego</em>, <em>Jordan</em> nebo <em>GTA</em>.</div>';

        if (q.length >= 3) {
            html += full('<div class="section-head" style="margin:20px 0 4px"><h2>Další produkty z e-shopů</h2></div>');
            if (!CFG.SERPER_KEY) html += '<div class="state-msg" style="padding:16px">Pro tisíce dalších produktů doplň SERPER_KEY do config.js.</div>';
            else if (t.webState === 'loading') html += '<div class="state-msg" style="padding:16px">Hledám v e-shopech...</div>';
            else if (t.webState === 'error') html += '<div class="state-msg" style="padding:16px">Hledání v e-shopech se nepovedlo. Zkontroluj SERPER_KEY v config.js.</div>';
            else if (t.web && !t.web.length) html += '<div class="state-msg" style="padding:16px">V e-shopech nic nenalezeno.</div>';
            else if (t.web) html += t.web.map((item, i) => cardHTML(item, i, 'add-web-item', false)).join('');
        }
        box.innerHTML = html;
    }

    async function addToList(item) {
        if (!state.user) { openAuth('login'); return; }
        const listId = await pickList();
        if (!listId) return;
        try {
            await db.addItem(listId, {
                title: item.title,
                url: item.url || '',
                price: item.price ?? null,
                image: safeUrl(item.image),
                note: item.subtitle || '',
            });
            toast(`Položka „${item.title}“ byla přidána do seznamu.`);
            state.search.targetListId = null;
        } catch (err) { toast(errMsg(err), 'error'); }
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
            go(btn.dataset.view);
        } else if (action === 'auth-open') {
            openAuth(btn.dataset.mode);
        } else if (action === 'auth-toggle') {
            state.authMode = state.authMode === 'login' ? 'signup' : 'login';
            openModal(authModalHTML());
        } else if (action === 'logout') {
            try { if (sb) await withTimeout(sb.auth.signOut(), 5000); } catch { /* ignorováno */ }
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
            try {
                state.detail = await db.getList(btn.dataset.id);
                state.view = 'detail';
                render();
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'delete-list') {
            const id = btn.dataset.id;
            if (confirm('Opravdu chceš smazat tento seznam?')) {
                try {
                    await db.deleteList(id);
                    toast('Seznam byl smazán.');
                    if (state.detail && state.detail.list.id === id) state.detail = null;
                    go(state.view === 'detail' ? 'lists' : state.view);
                } catch (err) { toast(errMsg(err), 'error'); }
            }
        } else if (action === 'add-own') {
            if (!state.user) { openAuth('login'); return; }
            if (!state.detail || !state.detail.list) { toast('Nejprve otevři konkrétní seznam.', 'error'); return; }
            openModal(newItemModalHTML());
        } else if (action === 'delete-item') {
            try {
                await db.deleteItem(btn.dataset.id);
                if (state.detail) {
                    state.detail = await db.getList(state.detail.list.id);
                    render();
                }
                toast('Položka byla odstraněna.');
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'share') {
            if (!state.detail) return;
            const enabled = !state.detail.list.share_token;
            try {
                const token = await db.setShare(state.detail.list.id, enabled);
                state.detail.list.share_token = token;
                render();
                if (token) toast('Seznam je nyní sdílený.');
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'unshare') {
            if (!state.detail) return;
            try {
                await db.setShare(state.detail.list.id, false);
                state.detail.list.share_token = null;
                render();
                toast('Sdílení bylo zrušeno.');
            } catch (err) { toast(errMsg(err), 'error'); }
        } else if (action === 'copy-share') {
            const inp = $('#shareInput');
            if (inp) {
                inp.select();
                try { await navigator.clipboard.writeText(inp.value); toast('Odkaz byl zkopírován do schránky.'); }
                catch { toast('Odkaz je označený, zkopíruj ho ručně (Ctrl+C).'); }
            }
        } else if (action === 'search-for-list') {
            if (state.detail && state.detail.list) state.search.targetListId = state.detail.list.id;
            await go('search');
            searchProducts('', 'all');
        } else if (action === 'search-tab') {
            searchProducts(state.search.q, btn.dataset.tab);
            render();
        } else if (action === 'search-clear') {
            searchProducts('', state.search.tab);
            render();
        } else if (action === 'clear-target') {
            state.search.targetListId = null;
            render();
        } else if (action === 'pick-choose') {
            finishPick(btn.dataset.id);
        } else if (action === 'home-cat') {
            state.search.targetListId = null;
            await go('search');
            searchProducts(btn.dataset.q, 'all');
            render();
        } else if (action === 'add-search-item') {
            const item = state.search.results[Number(btn.dataset.idx)];
            if (item) addToList(item);
        } else if (action === 'add-web-item') {
            const item = (state.search.web || [])[Number(btn.dataset.idx)];
            if (item) addToList(item);
        }
    });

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
                toast('Seznam byl vytvořen.');
                state.detail = await db.getList(list.id);
                state.view = 'detail';
                render();
            } else if (kind === 'newitem') {
                const title = form.elements.title.value.trim();
                const url = form.elements.url.value.trim();
                const rawPrice = String(form.elements.price.value || '').replace(/\s/g, '').replace(',', '.');
                const price = rawPrice && !Number.isNaN(Number(rawPrice)) ? Number(rawPrice) : null;
                const note = form.elements.note.value.trim();
                if (!title) { toast('Zadej prosím název věci.', 'error'); return; }
                if (!state.detail || !state.detail.list) {
                    closeModal();
                    toast('Chyba: není vybraný žádný seznam.', 'error');
                    return;
                }
                const listId = state.detail.list.id;
                await db.addItem(listId, { title, url: safeUrl(url) || url, price, note });
                closeModal();
                toast('Položka byla úspěšně přidána.');
                try {
                    state.detail = await db.getList(listId);
                    if (state.view === 'detail') render();
                } catch (err) { toast(errMsg(err), 'error'); }
            } else if (kind === 'pick-new') {
                const name = form.elements.name.value.trim();
                if (!name) return;
                const list = await db.createList({ name, description: '', occasion: 'vanoce' });
                finishPick(list.id);
            }
        } catch (err) {
            // okno nechávám otevřené, ať uživatel nepřijde o napsaný text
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
            searchTimer = setTimeout(() => searchProducts(q, state.search.tab), 200);
        } else if (inp.id === 'homeSearchInput') {
            const q = inp.value;
            state.search.q = q;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(async () => {
                await go('search');
                searchProducts(q, 'all');
                const si = $('#searchInput');
                if (si) { si.focus(); si.setSelectionRange(q.length, q.length); }
            }, 400);
        }
    });

    function initSnow() {
        const container = $('#snowContainer');
        if (!container) return;
        for (let i = 0; i < 22; i++) {
            const flake = document.createElement('div');
            flake.className = 'snowflake';
            flake.innerHTML = '❄';
            flake.style.left = `${Math.random() * 100}vw`;
            flake.style.fontSize = `${0.6 + Math.random() * 0.9}rem`;
            flake.style.animationDuration = `${6 + Math.random() * 8}s`;
            flake.style.animationDelay = `${Math.random() * 5}s`;
            container.appendChild(flake);
        }
    }

    async function init() {
        initSnow();
        await initAuth();
        renderAuthBox();

        const token = new URLSearchParams(location.search).get('s');
        if (token) {
            document.body.classList.add('shared-mode');
            try { state.shared = await db.getShared(token); } catch { state.shared = null; }
            state.view = 'shared';
            render();
            return;
        }

        await go('home');
        searchProducts('', 'all');
    }

    init();
})();