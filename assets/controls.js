/**
 * Live Editor no Personalizar — janela do Personalizar.
 *
 * Acrescenta o botão "Editor visual" ao cabeçalho e um painel de propriedades
 * à direita da pré-visualização. O painel recebe o elemento selecionado no
 * iframe, mostra um formulário (Conteúdo) ou o HTML, e devolve as alterações
 * à pré-visualização em tempo real.
 *
 * Fase 1: as alterações vivem só nesta sessão do Personalizar (são reaplicadas
 * quando a pré-visualização recarrega). A gravação no changeset chega na fase 2.
 */
(function (api) {
    'use strict';

    if (!api) {
        return;
    }

    var INLINE = ['A', 'ABBR', 'B', 'BR', 'CITE', 'CODE', 'DEL', 'EM', 'I', 'INS', 'MARK', 'Q', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U'];
    var VOID = ['IMG', 'INPUT', 'BR', 'HR', 'SOURCE', 'VIDEO', 'AUDIO', 'IFRAME', 'SVG'];

    var state = {
        on: false,
        scope: 'page',    // âmbito das novas edições: 'page' ou 'type' (todos os singles)
        sel: null,        // { selector, tag, html, crumb }
        draft: '',        // HTML atual do elemento selecionado (com alterações)
        path: '',         // caminho da página na pré-visualização
        key: '',          // chave da configuração wnvc_edits[chave] desta página
        edits: [],        // [{ s, cur, html }] por ordem de criação (s = seletor antes da edição)
        tab: 'content',
        timer: 0,
        seq: 0
    };

    var ui = {};

    /* ── DOM helpers ────────────────────────────────────────────────── */

    function h(tag, attrs, children) {
        var el = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            if (k === 'text') {
                el.textContent = attrs[k];
            } else if (k === 'class') {
                el.className = attrs[k];
            } else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) {
                el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
            }
        });
        (children || []).forEach(function (c) {
            if (c) {
                el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
            }
        });
        return el;
    }

    /** Interpreta o HTML de um único elemento num documento à parte (não executa nada). */
    function parse(html) {
        var doc = document.implementation.createHTMLDocument('');
        doc.body.innerHTML = html;
        var els = doc.body.children;
        return els.length === 1 ? els[0] : null;
    }

    function isTextual(el) {
        if (VOID.indexOf(el.tagName) !== -1) {
            return false;
        }
        for (var i = 0; i < el.childNodes.length; i++) {
            var n = el.childNodes[i];
            if (n.nodeType === 1 && INLINE.indexOf(n.tagName) === -1) {
                return false;
            }
        }
        return true;
    }

    /* ── Interface ──────────────────────────────────────────────────── */

    function build() {
        // Lápis flutuante no canto inferior direito da pré-visualização.
        ui.toggle = h('button', {
            type: 'button',
            id: 'wnvc-fab',
            'aria-pressed': 'false',
            'aria-label': 'Editor visual',
            title: 'Editor visual: selecionar e editar elementos'
        });
        ui.toggle.innerHTML =
            '<svg class="wnvc-fab-pencil" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>' +
            '<svg class="wnvc-fab-close" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
        document.body.appendChild(ui.toggle);

        // Botão das camadas (acima do lápis, só com o modo de edição ligado).
        ui.layersBtn = h('button', {
            type: 'button',
            id: 'wnvc-layers-fab',
            'aria-label': 'Camadas da página',
            title: 'Camadas da página'
        });
        ui.layersBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 10 5-10 5L2 7Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></svg>';
        document.body.appendChild(ui.layersBtn);

        ui.tabs = ['content', 'style', 'html', 'layers'].map(function (name) {
            return h('button', {
                type: 'button',
                role: 'tab',
                'class': 'wnvc-tab',
                'data-tab': name,
                text: { content: 'Conteúdo', style: 'Style', html: 'HTML', layers: 'Camadas' }[name]
            });
        });

        ui.crumb = h('nav', { 'class': 'wnvc-crumb', 'aria-label': 'Caminho do elemento' });
        ui.body = h('div', { 'class': 'wnvc-body' });
        ui.status = h('span', { 'class': 'wnvc-status' });
        ui.reset = h('button', { type: 'button', 'class': 'button-link wnvc-reset', text: 'Repor original', hidden: true });
        ui.close = h('button', { type: 'button', 'class': 'wnvc-close', 'aria-label': 'Fechar editor visual' }, [
            h('span', { 'class': 'dashicons dashicons-no-alt', 'aria-hidden': 'true' })
        ]);

        ui.panel = h('aside', { id: 'wnvc-panel', 'aria-label': 'Propriedades do elemento' }, [
            h('header', { 'class': 'wnvc-head' }, [
                h('strong', { text: 'Propriedades' }),
                ui.status,
                ui.close
            ]),
            ui.crumb,
            h('div', { 'class': 'wnvc-tabs', role: 'tablist' }, ui.tabs),
            ui.body,
            h('footer', { 'class': 'wnvc-foot' }, [
                ui.reset,
                h('p', { 'class': 'wnvc-note', text: 'As alterações ficam em rascunho até carregar em Publicar.' })
            ])
        ]);

        (document.querySelector('.wp-full-overlay') || document.body).appendChild(ui.panel);

        ui.toggle.addEventListener('click', function () {
            setMode(!state.on);
        });
        // Fechar o painel limpa a seleção; o modo de edição continua ligado.
        ui.close.addEventListener('click', function () {
            api.previewer.send('wnvc-clear');
            api.previewer.send('wnvc-hover-path', null);
            state.sel = null;
            state.layersOpen = false;
            render();
        });
        ui.layersBtn.addEventListener('click', function () {
            if (!state.on) {
                setMode(true);
            }
            var showing = state.layersOpen && state.tab === 'layers';
            state.layersOpen = !showing;
            state.tab = showing ? 'content' : 'layers';
            render();
        });
        ui.tabs.forEach(function (tab) {
            tab.addEventListener('click', function () {
                state.tab = tab.getAttribute('data-tab');
                render();
            });
        });
        ui.reset.addEventListener('click', resetElement);

        render();
    }

    function setMode(on) {
        state.on = !!on;
        ui.toggle.classList.toggle('is-active', state.on);
        ui.toggle.setAttribute('aria-pressed', state.on ? 'true' : 'false');
        ui.toggle.setAttribute('aria-label', state.on ? 'Sair do editor visual' : 'Editor visual');
        document.body.classList.toggle('wnvc-editing', state.on);
        api.previewer.send('wnvc-mode', state.on);
        if (!state.on) {
            state.sel = null;
        }
        render();

        if (state.on) {
            // Confirma que a pré-visualização tem o editor carregado.
            state.alive = false;
            api.previewer.send('wnvc-ping');
            window.setTimeout(function () {
                if (state.on && !state.alive) {
                    // O painel está fechado sem seleção: o aviso vai para o próprio lápis.
                    ui.toggle.classList.add('is-error');
                    ui.toggle.title = 'A pré-visualização não respondeu. Recarregue a página do Personalizar.';
                    window.alert(ui.toggle.title);
                }
            }, 3000);
        }
    }

    function setStatus(text, kind) {
        ui.status.textContent = text || '';
        ui.status.className = 'wnvc-status' + (kind ? ' is-' + kind : '');
    }

    function currentEdit() {
        if (!state.sel) {
            return null;
        }
        for (var i = 0; i < state.edits.length; i++) {
            if (state.edits[i].cur === state.sel.selector) {
                return state.edits[i];
            }
        }
        return null;
    }

    function render() {
        // O painel só aparece com um elemento selecionado: assim não tapa a página antes da escolha.
        // (ou com as camadas abertas pelo botão próprio).
        document.body.classList.toggle('wnvc-open', state.on && (!!state.sel || (state.layersOpen && state.tab === 'layers')));
        ui.tabs.forEach(function (tab) {
            var on = tab.getAttribute('data-tab') === state.tab;
            tab.classList.toggle('is-active', on);
            tab.setAttribute('aria-selected', on ? 'true' : 'false');
        });

        renderCrumb();
        ui.body.innerHTML = '';

        var edit = currentEdit();
        ui.reset.hidden = !edit;
        setStatus(edit ? 'Editado' : (state.sel ? 'Original' : ''), edit ? 'edited' : '');

        if (state.tab === 'layers') {
            renderLayers();
            return;
        }

        if (!state.sel) {
            ui.body.appendChild(h('div', { 'class': 'wnvc-empty' }, [
                h('span', { 'class': 'dashicons dashicons-move', 'aria-hidden': 'true' }),
                h('p', { text: 'Clique num elemento da pré-visualização para ver e editar as suas propriedades.' }),
                h('p', { 'class': 'wnvc-hint', text: 'Esc limpa a seleção. Os links não navegam enquanto o editor está ativo.' })
            ]));
            return;
        }

        if (state.tab !== 'style') {
            renderScope();
        }
        if (state.tab === 'html') {
            renderHtml();
        } else if (state.tab === 'style') {
            renderStyle();
        } else {
            renderContent();
        }
    }

    function renderCrumb() {
        ui.crumb.innerHTML = '';
        if (!state.sel) {
            ui.crumb.hidden = true;
            return;
        }
        ui.crumb.hidden = false;
        var list = state.sel.crumb || [];
        list.forEach(function (item, i) {
            if (i > 0) {
                ui.crumb.appendChild(h('span', { 'class': 'wnvc-sep', text: '›', 'aria-hidden': 'true' }));
            }
            var last = i === list.length - 1;
            var b = h('button', { type: 'button', 'class': 'wnvc-crumb-item' + (last ? ' is-current' : ''), text: item.label });
            if (!last) {
                b.addEventListener('click', function () {
                    api.previewer.send('wnvc-select-path', item.selector);
                });
            }
            ui.crumb.appendChild(b);
        });
        window.requestAnimationFrame(function () {
            ui.crumb.scrollLeft = ui.crumb.scrollWidth;
        });
    }

    /* ── Separador Conteúdo ─────────────────────────────────────────── */

    function field(labelText, input, hint) {
        var id = 'wnvc-f' + (++state.seq);
        input.id = id;
        return h('div', { 'class': 'wnvc-field' }, [
            h('label', { 'for': id, text: labelText }),
            input,
            hint ? h('p', { 'class': 'wnvc-hint', text: hint }) : null
        ]);
    }

    function textInput(value, onInput, attrs) {
        var input = h('input', Object.assign({ type: 'text', 'class': 'wnvc-input' }, attrs || {}));
        input.value = value || '';
        input.addEventListener('input', function () {
            onInput(input.value);
        });
        return input;
    }

    /* Nomes amigáveis: o painel nunca mostra tags nem HTML no separador Conteúdo. */
    function friendlyName(el) {
        var t = el.tagName;
        if (/^H[1-6]$/.test(t)) {
            return 'Título';
        }
        var names = {
            A: 'Link', IMG: 'Imagem', P: 'Parágrafo', BUTTON: 'Botão', UL: 'Lista', OL: 'Lista', LI: 'Item de lista',
            SECTION: 'Secção', HEADER: 'Cabeçalho', FOOTER: 'Rodapé', NAV: 'Navegação', ARTICLE: 'Item', FIGURE: 'Imagem',
            FIGCAPTION: 'Legenda', BLOCKQUOTE: 'Citação', LABEL: 'Rótulo', SMALL: 'Texto pequeno', STRONG: 'Destaque'
        };
        if (names[t]) {
            return names[t];
        }
        if (t === 'A' || el.getAttribute('role') === 'button' || /\bbtn\b|button/i.test(el.getAttribute('class') || '')) {
            return 'Botão';
        }
        return isTextual(el) ? 'Texto' : 'Bloco';
    }

    function kindLabel(el) {
        return friendlyName(el);
    }

    /** Campo de texto editável como texto (negrito/itálico), sem mostrar HTML. */
    function richText(target, onChange) {
        var wrap = h('div', { 'class': 'wnvc-rt' });
        var bar = h('div', { 'class': 'wnvc-rt-bar' });
        var box = h('div', { 'class': 'wnvc-rt-box', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true' });
        box.innerHTML = target.innerHTML.trim();

        [['bold', 'B', 'Negrito'], ['italic', 'I', 'Itálico']].forEach(function (c) {
            var b = h('button', { type: 'button', 'class': 'wnvc-rt-btn wnvc-rt-' + c[0], title: c[2], text: c[1] });
            b.addEventListener('mousedown', function (e) {
                e.preventDefault();
            });
            b.addEventListener('click', function () {
                box.focus();
                document.execCommand(c[0]);
                sync();
            });
            bar.appendChild(b);
        });

        function sync() {
            // Só formatação inline: sem divs nem estilos colados de outros sítios.
            var tmp = document.implementation.createHTMLDocument('').body;
            tmp.innerHTML = box.innerHTML;
            tmp.querySelectorAll('*').forEach(function (n) {
                if (['B', 'STRONG', 'I', 'EM', 'BR', 'A', 'SPAN', 'U', 'SMALL', 'MARK', 'SUP', 'SUB'].indexOf(n.tagName) === -1) {
                    n.replaceWith.apply(n, Array.prototype.slice.call(n.childNodes));
                } else {
                    n.removeAttribute('style');
                }
            });
            target.innerHTML = tmp.innerHTML.replace(/(<br>\s*)+$/, '');
            onChange();
        }

        box.addEventListener('input', sync);
        box.addEventListener('paste', function (e) {
            e.preventDefault();
            var text = (e.clipboardData || window.clipboardData).getData('text/plain');
            document.execCommand('insertText', false, text);
        });
        box.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                document.execCommand('insertLineBreak');
            }
        });

        wrap.appendChild(bar);
        wrap.appendChild(box);
        return wrap;
    }

    /** Campo de imagem: miniatura, trocar pela Biblioteca de Média e URL. */
    function imageField(labelText, url, onPick, alt) {
        var box = h('div', { 'class': 'wnvc-field wnvc-img' });
        box.appendChild(h('label', { text: labelText }));
        var thumb = h('img', { 'class': 'wnvc-thumb', alt: '', src: url || '' });
        box.appendChild(thumb);

        function set(u, a) {
            thumb.src = u;
            onPick(u, a);
        }

        if (window.wp && window.wp.media) {
            var pick = h('button', { type: 'button', 'class': 'button', text: 'Trocar imagem' });
            pick.addEventListener('click', function () {
                var frame = window.wp.media({ title: 'Escolher imagem', library: { type: 'image' }, multiple: false });
                frame.on('select', function () {
                    var a = frame.state().get('selection').first().toJSON();
                    urlInput.value = a.url;
                    set(a.url, a.alt || '');
                });
                frame.open();
            });
            box.appendChild(pick);
        }
        var urlInput = h('input', { type: 'text', 'class': 'wnvc-input wnvc-url', placeholder: 'https://', 'aria-label': labelText + ' (endereço)' });
        urlInput.value = url || '';
        urlInput.addEventListener('change', function () {
            set(urlInput.value.trim(), null);
        });
        box.appendChild(urlInput);

        if (alt) {
            box.appendChild(field('Texto alternativo', textInput(alt.value, alt.onInput), 'Descreve a imagem para leitores de ecrã e motores de busca.'));
        }
        return box;
    }

    function setImg(img, url, altText) {
        img.setAttribute('src', url);
        img.removeAttribute('srcset');
        img.removeAttribute('sizes');
        if (altText && !img.getAttribute('alt')) {
            img.setAttribute('alt', altText);
        }
    }

    function linkFields(a, commit, labelText) {
        var box = h('div', { 'class': 'wnvc-sub' });
        box.appendChild(field(labelText || 'Link', textInput(a.getAttribute('href'), function (v) {
            a.setAttribute('href', v);
            commit();
        }, { placeholder: 'https://' })));
        var blank = h('input', { type: 'checkbox' });
        blank.checked = a.getAttribute('target') === '_blank';
        blank.addEventListener('change', function () {
            if (blank.checked) {
                a.setAttribute('target', '_blank');
                a.setAttribute('rel', 'noopener');
            } else {
                a.removeAttribute('target');
            }
            commit();
        });
        box.appendChild(h('label', { 'class': 'wnvc-check' }, [blank, ' Abrir num novo separador']));
        return box;
    }

    /** Texto "folha": só texto e formatação inline, com conteúdo visível. */
    function isTextLeaf(n) {
        return isTextual(n) && (n.textContent || '').trim() !== '' && VOID.indexOf(n.tagName) === -1;
    }

    /**
     * Junta o que é editável dentro de um bloco (ex.: card de um CPT):
     * textos, imagens (<img> e de fundo) e links, pela ordem em que aparecem.
     */
    function collect(root) {
        var items = [];
        var bgs = {};
        ((state.sel && state.sel.backgrounds) || []).forEach(function (b) {
            bgs[b.i] = b.url;
        });
        var all = root.querySelectorAll('*');
        var index = new Map();
        for (var i = 0; i < all.length; i++) {
            index.set(all[i], i);
        }
        if (bgs[-1] !== undefined) {
            items.push({ type: 'bg', el: root, url: bgs[-1] });
        }
        if (root.tagName === 'A') {
            items.push({ type: 'link', el: root });
        }

        (function walk(node) {
            for (var c = node.firstElementChild; c; c = c.nextElementSibling) {
                if (items.length >= 40) {
                    return;
                }
                var i = index.get(c);
                if (bgs[i] !== undefined) {
                    items.push({ type: 'bg', el: c, url: bgs[i] });
                }
                if (c.tagName === 'IMG') {
                    items.push({ type: 'img', el: c });
                    continue;
                }
                if (isTextLeaf(c)) {
                    items.push({ type: 'text', el: c });
                    if (c.tagName === 'A') {
                        items.push({ type: 'link', el: c });
                    }
                    // Links dentro do texto ficam editáveis no próprio texto.
                    continue;
                }
                if (c.tagName === 'A') {
                    items.push({ type: 'link', el: c });
                }
                walk(c);
            }
        })(root);
        return items;
    }

    /* ── Dados do post (título, resumo, imagem destacada) ────────────── */

    var postCache = {};

    function resolvePost(ref) {
        var key = ref.id ? 'id:' + ref.id : 'href:' + ref.href;
        if (postCache[key] !== undefined) {
            return Promise.resolve(postCache[key]);
        }
        var body = new URLSearchParams();
        body.set('action', 'wnvc_resolve_post');
        body.set('nonce', CFG.nonce || '');
        if (ref.id) {
            body.set('id', String(ref.id));
        } else {
            body.set('href', ref.href);
        }
        return fetch(CFG.ajaxUrl, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: body.toString()
        }).then(function (r) {
            return r.json();
        }).then(function (json) {
            var post = json && json.success && json.data ? json.data.post : null;
            postCache[key] = post || null;
            return postCache[key];
        }).catch(function () {
            return null;
        });
    }

    /** Configuração wnvc_post[ID]: rascunho no changeset, gravada no post ao Publicar. */
    function postSetting(post) {
        var id = 'wnvc_post[' + post.id + ']';
        if (!api.has(id)) {
            api.create(id, id, { title: post.title, excerpt: post.excerpt, thumbnail: post.thumbnail }, {
                transport: 'refresh',
                previewer: api.previewer
            });
        }
        return api(id);
    }

    function setPost(post, patch) {
        var s = postSetting(post);
        s.set(Object.assign({}, s.get(), patch));
        setStatus('Post alterado', 'edited');
    }

    function renderPostSection(form) {
        var post = state.post;
        var value = postSetting(post).get();
        var box = h('section', { 'class': 'wnvc-post' });

        var head = h('div', { 'class': 'wnvc-post-head' }, [
            h('span', { 'class': 'wnvc-kind', text: 'Post · ' + (post.type || 'Post') }),
            post.editUrl ? h('a', { href: post.editUrl, target: '_blank', rel: 'noopener', text: 'Abrir no editor' }) : null
        ]);
        box.appendChild(head);

        // Os campos gravam ao sair do campo: cada alteração recarrega a pré-visualização.
        var title = h('input', { type: 'text', 'class': 'wnvc-input' });
        title.value = value.title || '';
        title.addEventListener('change', function () {
            setPost(post, { title: title.value });
        });
        box.appendChild(field('Título', title));

        if (post.supports && post.supports.excerpt) {
            var ex = h('textarea', { 'class': 'wnvc-input', rows: 3 });
            ex.value = value.excerpt || '';
            ex.addEventListener('change', function () {
                setPost(post, { excerpt: ex.value });
            });
            box.appendChild(field('Resumo', ex));
        }

        if (post.supports && post.supports.thumbnail && window.wp && window.wp.media) {
            var wrap = h('div', { 'class': 'wnvc-field wnvc-img' }, [h('label', { text: 'Imagem destacada' })]);
            var thumb = h('img', { 'class': 'wnvc-thumb', alt: '', src: post.thumbUrl || '' });
            thumb.hidden = !value.thumbnail || !post.thumbUrl;
            wrap.appendChild(thumb);
            var row = h('div', { 'class': 'wnvc-row' });
            var pick = h('button', { type: 'button', 'class': 'button', text: value.thumbnail ? 'Trocar imagem' : 'Escolher imagem' });
            pick.addEventListener('click', function () {
                var frame = window.wp.media({ title: 'Imagem destacada', library: { type: 'image' }, multiple: false });
                frame.on('select', function () {
                    var a = frame.state().get('selection').first().toJSON();
                    post.thumbUrl = (a.sizes && a.sizes.medium ? a.sizes.medium.url : a.url);
                    setPost(post, { thumbnail: a.id });
                });
                frame.open();
            });
            row.appendChild(pick);
            if (value.thumbnail) {
                var rm = h('button', { type: 'button', 'class': 'button-link wnvc-reset', text: 'Remover' });
                rm.addEventListener('click', function () {
                    post.thumbUrl = '';
                    setPost(post, { thumbnail: 0 });
                });
                row.appendChild(rm);
            }
            wrap.appendChild(row);
            box.appendChild(wrap);
        }

        box.appendChild(h('p', { 'class': 'wnvc-hint', text: 'Grava no próprio post ao Publicar e vale em todas as páginas onde aparece.' }));
        if (currentEdit()) {
            box.appendChild(h('p', { 'class': 'wnvc-hint is-warn', text: 'Este bloco tem alterações só desta página, que se sobrepõem aos dados do post. Use "Repor original" para ver os dados do post.' }));
        }
        form.appendChild(box);
    }

    function renderContent() {
        var el = parse(state.draft);
        if (!el) {
            ui.body.appendChild(h('div', { 'class': 'wnvc-empty' }, [h('p', { text: 'Este elemento não pode ser lido. Use o separador HTML.' })]));
            return;
        }

        var form = h('div', { 'class': 'wnvc-form' });
        function commit() {
            update(el.outerHTML);
        }

        if (state.post) {
            renderPostSection(form);
            form.appendChild(h('p', { 'class': 'wnvc-kind wnvc-sep-title', text: 'Nesta página' }));
        }

        if (el.tagName === 'IMG') {
            form.appendChild(h('p', { 'class': 'wnvc-kind', text: 'Imagem' }));
            form.appendChild(imageField('Imagem', el.getAttribute('src'), function (u, a) {
                setImg(el, u, a);
                commit();
            }, {
                value: el.getAttribute('alt'),
                onInput: function (v) {
                    el.setAttribute('alt', v);
                    commit();
                }
            }));
        } else if (isTextLeaf(el)) {
            form.appendChild(h('p', { 'class': 'wnvc-kind', text: friendlyName(el) }));
            form.appendChild(h('div', { 'class': 'wnvc-field' }, [h('label', { text: 'Texto' }), richText(el, commit)]));
            if (el.tagName === 'A') {
                form.appendChild(linkFields(el, commit));
            }
            var ownBg = ((state.sel && state.sel.backgrounds) || []).filter(function (b) { return b.i === -1; })[0];
            if (ownBg) {
                form.appendChild(imageField('Imagem de fundo', ownBg.url, function (u) {
                    el.style.backgroundImage = 'url("' + u.replace(/"/g, '%22') + '")';
                    commit();
                }));
            }
        } else {
            var items = collect(el);
            form.appendChild(h('p', { 'class': 'wnvc-kind', text: friendlyName(el) + (items.length ? ' · ' + items.length + ' campos' : '') }));
            if (!items.length) {
                form.appendChild(h('p', { 'class': 'wnvc-hint', text: 'Este bloco não tem textos nem imagens. Selecione um elemento dentro dele ou use o separador Style.' }));
            }
            var counts = {};
            items.forEach(function (it) {
                if (it.type === 'text') {
                    var name = it.el.tagName === 'A' ? 'Texto do link' : friendlyName(it.el);
                    counts[name] = (counts[name] || 0) + 1;
                    var preview = (it.el.textContent || '').trim();
                    form.appendChild(h('div', { 'class': 'wnvc-field' }, [
                        h('label', { text: name + (counts[name] > 1 ? ' ' + counts[name] : ''), title: preview }),
                        richText(it.el, commit)
                    ]));
                } else if (it.type === 'img') {
                    form.appendChild(imageField('Imagem', it.el.getAttribute('src'), function (u, a) {
                        setImg(it.el, u, a);
                        commit();
                    }, {
                        value: it.el.getAttribute('alt'),
                        onInput: function (v) {
                            it.el.setAttribute('alt', v);
                            commit();
                        }
                    }));
                } else if (it.type === 'bg') {
                    form.appendChild(imageField('Imagem de fundo', it.url, function (u) {
                        it.el.style.backgroundImage = 'url("' + u.replace(/"/g, '%22') + '")';
                        commit();
                    }));
                } else if (it.type === 'link') {
                    var txt = (it.el.textContent || '').trim();
                    form.appendChild(linkFields(it.el, commit, txt ? 'Link de «' + (txt.length > 28 ? txt.slice(0, 28) + '…' : txt) + '»' : 'Link do bloco'));
                }
            });
        }

        var adv = h('details', { 'class': 'wnvc-adv' }, [h('summary', { text: 'Atributos' })]);
        adv.appendChild(field('Classes CSS', textInput(el.getAttribute('class'), function (v) {
            if (v.trim()) {
                el.setAttribute('class', v);
            } else {
                el.removeAttribute('class');
            }
            commit();
        })));
        adv.appendChild(field('ID', textInput(el.id, function (v) {
            if (v.trim()) {
                el.id = v.trim();
            } else {
                el.removeAttribute('id');
            }
            commit();
        })));
        form.appendChild(adv);

        ui.body.appendChild(form);
    }

    /* ── Separador Style ────────────────────────────────────────────── */

    var CFG = window.WNVC || {};

    var STYLE_GROUPS = [
        ['Layout', [
            ['display', 'Exibição', ['', 'block', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline', 'none']],
            ['flex-direction', 'Direção', ['', 'row', 'column', 'row-reverse', 'column-reverse']],
            ['justify-content', 'Distribuir', ['', 'flex-start', 'center', 'flex-end', 'space-between', 'space-around']],
            ['align-items', 'Alinhar', ['', 'stretch', 'flex-start', 'center', 'flex-end', 'baseline']],
            ['gap', 'Espaço entre itens']
        ]],
        ['Espaçamento', [
            ['margin', 'Margem'],
            ['padding', 'Preenchimento']
        ]],
        ['Tamanho', [
            ['width', 'Largura'],
            ['max-width', 'Largura máxima'],
            ['height', 'Altura'],
            ['min-height', 'Altura mínima']
        ]],
        ['Tipografia', [
            ['font-family', 'Fonte'],
            ['font-size', 'Tamanho'],
            ['font-weight', 'Peso', ['', '300', '400', '500', '600', '700', '800', '900']],
            ['line-height', 'Altura da linha'],
            ['letter-spacing', 'Espaçamento de letras'],
            ['text-align', 'Alinhamento', ['', 'left', 'center', 'right', 'justify']],
            ['text-transform', 'Maiúsculas', ['', 'none', 'uppercase', 'lowercase', 'capitalize']],
            ['color', 'Cor do texto', 'color']
        ]],
        ['Fundo', [
            ['background-color', 'Cor de fundo', 'color'],
            ['background-image', 'Imagem de fundo']
        ]],
        ['Borda', [
            ['border', 'Borda'],
            ['border-radius', 'Cantos arredondados']
        ]],
        ['Efeitos', [
            ['box-shadow', 'Sombra'],
            ['opacity', 'Opacidade']
        ]]
    ];

    var CSS_START = '/* wnvc:start — gerado pelo editor visual; edite pelo painel Style */';
    var CSS_END = '/* wnvc:end */';

    function resetStyle() {
        state.styleTarget = '';
    }

    function cssSetting() {
        return CFG.canCss && CFG.cssSetting && api.has(CFG.cssSetting) ? api(CFG.cssSetting) : null;
    }

    /* Breakpoints: Tablet e Telemóvel, como os botões de dispositivo do Personalizar. */
    var BREAKPOINTS = { tablet: 1024, mobile: 767 };
    var DEVICES = [['desktop', 'Computador'], ['tablet', 'Tablet'], ['mobile', 'Telemóvel']];

    function currentDevice() {
        var d = api.previewedDevice ? api.previewedDevice.get() : 'desktop';
        return BREAKPOINTS[d] ? d : 'desktop';
    }

    function parseRules(text, rules) {
        var re = /([^{}]+)\{([^}]*)\}/g;
        var m;
        while ((m = re.exec(text))) {
            var sel = m[1].trim().replace(/^:root\s+/, '');
            var decls = rules[sel] = rules[sel] || {};
            m[2].split(';').forEach(function (d) {
                var i = d.indexOf(':');
                if (i > 0) {
                    decls[d.slice(0, i).trim()] = d.slice(i + 1).trim();
                }
            });
        }
    }

    /**
     * Lê as regras do bloco gerido dentro do CSS adicional:
     * { '': { seletor: { prop: valor } }, tablet: {…}, mobile: {…} }.
     */
    function readRules() {
        var s = cssSetting();
        var css = s ? String(s.get() || '') : '';
        var a = css.indexOf('/* wnvc:start');
        var b = css.indexOf(CSS_END);
        var all = { '': {}, tablet: {}, mobile: {} };
        if (a === -1 || b === -1 || b < a) {
            return all;
        }
        var block = css.slice(css.indexOf('*/', a) + 2, b);
        // Primeiro os blocos @media (gerados por writeRules), depois o resto.
        block = block.replace(/@media \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/g, function (m0, w, inner) {
            var key = Object.keys(BREAKPOINTS).filter(function (k) {
                return String(BREAKPOINTS[k]) === w;
            })[0];
            if (key) {
                parseRules(inner, all[key]);
            }
            return '';
        });
        parseRules(block, all['']);
        return all;
    }

    function ruleLines(rules) {
        var lines = [];
        Object.keys(rules || {}).forEach(function (sel) {
            var props = Object.keys(rules[sel]).filter(function (p) {
                return rules[sel][p] !== '';
            });
            if (props.length) {
                // :root aumenta a especificidade para vencer o CSS do tema.
                lines.push(':root ' + sel + ' { ' + props.map(function (p) {
                    return p + ': ' + rules[sel][p] + ';';
                }).join(' ') + ' }');
            }
        });
        return lines;
    }

    /** Reescreve o bloco gerido; o CSS manual fora do bloco fica intacto. */
    function writeRules(rules) {
        var s = cssSetting();
        if (!s) {
            return;
        }
        var css = String(s.get() || '');
        var lines = ruleLines(rules['']);
        // Ordem: base, Tablet, Telemóvel (o mais estreito vence).
        ['tablet', 'mobile'].forEach(function (k) {
            var inner = ruleLines(rules[k]);
            if (inner.length) {
                lines.push('@media (max-width: ' + BREAKPOINTS[k] + 'px) {\n' + inner.join('\n') + '\n}');
            }
        });
        var block = lines.length ? CSS_START + '\n' + lines.join('\n') + '\n' + CSS_END : '';

        var a = css.indexOf('/* wnvc:start');
        var b = css.indexOf(CSS_END);
        if (a !== -1 && b !== -1 && b > a) {
            css = css.slice(0, a) + block + css.slice(b + CSS_END.length);
        } else if (block) {
            css = css.replace(/\s*$/, '') + (css.trim() ? '\n\n' : '') + block;
        }
        s.set(css.replace(/\n{3,}/g, '\n\n').trim() + (css.trim() ? '\n' : ''));
    }

    /** Alvos possíveis: classes e id do elemento, ou só este elemento (atributo style). */
    function styleTargets(el) {
        var list = [];
        if (CFG.canCss) {
            (el.getAttribute('class') || '').trim().split(/\s+/).forEach(function (c) {
                if (/^-?[_a-zA-Z][_a-zA-Z0-9-]*$/.test(c)) {
                    list.push({ value: '.' + c, label: 'Classe .' + c });
                }
            });
            if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) {
                list.push({ value: '#' + el.id, label: 'ID #' + el.id });
            }
        }
        list.push({ value: 'inline', label: 'Só este elemento' });
        return list;
    }

    function validCss(v) {
        return !/[{};<>]|\/\*/.test(v);
    }

    function renderStyle() {
        var el = parse(state.draft);
        if (!el) {
            ui.body.appendChild(h('div', { 'class': 'wnvc-empty' }, [h('p', { text: 'Este elemento não pode ser lido. Use o separador HTML.' })]));
            return;
        }

        var targets = styleTargets(el);
        if (!state.styleTarget || !targets.some(function (t) { return t.value === state.styleTarget; })) {
            state.styleTarget = targets[0].value;
        }
        var scope = state.styleTarget;
        var device = currentDevice();
        var media = device === 'desktop' ? '' : device;
        var all = scope === 'inline' ? null : readRules();
        var rules = all ? all[media] : null;
        var comp = (state.sel && state.sel.computed) || {};

        var wrap = h('div', { 'class': 'wnvc-form wnvc-style' });

        var sel = h('select', { 'class': 'wnvc-input' });
        targets.forEach(function (t) {
            var o = h('option', { value: t.value, text: t.label });
            o.selected = t.value === scope;
            sel.appendChild(o);
        });
        sel.addEventListener('change', function () {
            state.styleTarget = sel.value;
            render();
        });

        // Dispositivo: os mesmos botões do rodapé do Personalizar.
        var devs = h('div', { 'class': 'wnvc-devices', role: 'group', 'aria-label': 'Dispositivo' });
        DEVICES.forEach(function (d) {
            var b = h('button', {
                type: 'button',
                'class': 'wnvc-dev' + (d[0] === device ? ' is-active' : ''),
                'aria-pressed': d[0] === device ? 'true' : 'false',
                text: d[1]
            });
            b.addEventListener('click', function () {
                if (api.previewedDevice) {
                    api.previewedDevice.set(d[0]);
                }
            });
            devs.appendChild(b);
        });
        wrap.appendChild(field('Dispositivo', devs, media
            ? 'Estes valores só valem até ' + BREAKPOINTS[media] + ' px de largura e sobrepõem os de Computador.'
            : 'Valores base, para todos os ecrãs.'));

        wrap.appendChild(field('Aplicar a', sel, scope === 'inline'
            ? 'Grava no atributo style deste elemento, nesta página.'
            : 'Grava no CSS adicional do tema: vale para todos os elementos com ' + scope + ' no site.'));

        if (scope === 'inline' && media) {
            wrap.appendChild(h('p', { 'class': 'wnvc-hint is-warn', text: 'Os estilos só deste elemento valem em todos os dispositivos. Para um estilo só neste dispositivo, escolha uma classe em "Aplicar a".' }));
        }

        function current(prop) {
            if (scope === 'inline') {
                return el.style.getPropertyValue(prop) || '';
            }
            return (rules && rules[scope] && rules[scope][prop]) || '';
        }

        function setProp(prop, value, msg) {
            value = String(value || '').trim();
            if (!validCss(value)) {
                msg.textContent = 'Valor inválido.';
                return;
            }
            msg.textContent = '';
            if (scope === 'inline') {
                if (value) {
                    el.style.setProperty(prop, value);
                } else {
                    el.style.removeProperty(prop);
                }
                if (!el.getAttribute('style')) {
                    el.removeAttribute('style');
                }
                update(el.outerHTML);
                return;
            }
            all = readRules();
            rules = all[media];
            rules[scope] = rules[scope] || {};
            if (value) {
                rules[scope][prop] = value;
            } else {
                delete rules[scope][prop];
                if (!Object.keys(rules[scope]).length) {
                    delete rules[scope];
                }
            }
            writeRules(all);
            setStatus('Estilo alterado', 'edited');
        }

        STYLE_GROUPS.forEach(function (group, gi) {
            var box = h('details', { 'class': 'wnvc-group' }, [h('summary', { text: group[0] })]);
            var has = false;
            group[1].forEach(function (def) {
                var prop = def[0];
                var val = current(prop);
                has = has || !!val;
                var msg = h('p', { 'class': 'wnvc-hint is-error' });
                var input;
                if (Array.isArray(def[2])) {
                    input = h('select', { 'class': 'wnvc-input' });
                    def[2].forEach(function (opt) {
                        var o = h('option', { value: opt, text: opt || ('— ' + (comp[prop] || 'herdado') + ' —') });
                        o.selected = opt === val;
                        input.appendChild(o);
                    });
                    input.addEventListener('change', function () {
                        setProp(prop, input.value, msg);
                    });
                } else {
                    input = h('input', { type: 'text', 'class': 'wnvc-input', placeholder: comp[prop] || '' });
                    input.value = val;
                    var t = 0;
                    input.addEventListener('input', function () {
                        window.clearTimeout(t);
                        t = window.setTimeout(function () {
                            setProp(prop, input.value, msg);
                        }, 200);
                    });
                }
                var row = field(def[1], input);
                if (def[2] === 'color') {
                    var swatch = h('input', { type: 'color', 'class': 'wnvc-swatch', 'aria-label': def[1] });
                    swatch.value = toHex(val || comp[prop]);
                    swatch.addEventListener('input', function () {
                        input.value = swatch.value;
                        setProp(prop, swatch.value, msg);
                    });
                    input.addEventListener('input', function () {
                        if (/^#[0-9a-f]{6}$/i.test(input.value)) {
                            swatch.value = input.value;
                        }
                    });
                    row.classList.add('has-swatch');
                    row.insertBefore(swatch, input);
                }
                row.appendChild(msg);
                box.appendChild(row);
            });
            box.open = has || gi === 0;
            wrap.appendChild(box);
        });

        if (!CFG.canCss) {
            wrap.appendChild(h('p', { 'class': 'wnvc-hint', text: 'Sem permissão para editar o CSS adicional: só é possível estilizar este elemento.' }));
        }

        ui.body.appendChild(wrap);
    }

    function toHex(color) {
        var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color || '');
        if (m) {
            return '#' + [m[1], m[2], m[3]].map(function (n) {
                return ('0' + parseInt(n, 10).toString(16)).slice(-2);
            }).join('');
        }
        return /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#000000';
    }

    /* ── Separador Camadas ──────────────────────────────────────────── */

    var tree = { kids: {}, open: { body: true }, pending: {} };

    function resetTree() {
        tree.kids = {};
        tree.pending = {};
    }

    function requestKids(selector) {
        if (tree.kids[selector] || tree.pending[selector]) {
            return;
        }
        tree.pending[selector] = true;
        api.previewer.send('wnvc-children', selector);
    }

    function renderLayers() {
        ui.layers = h('div', { 'class': 'wnvc-layers' });
        ui.body.appendChild(ui.layers);
        // Abre o caminho até ao elemento selecionado.
        if (state.sel) {
            (state.sel.crumb || []).slice(0, -1).forEach(function (c) {
                tree.open[c.selector] = true;
            });
        }
        Object.keys(tree.open).forEach(function (k) {
            if (tree.open[k]) {
                requestKids(k);
            }
        });
        drawTree();
    }

    function drawTree() {
        if (!ui.layers || !document.contains(ui.layers)) {
            return;
        }
        ui.layers.innerHTML = '';
        ui.layers.appendChild(layerList('body', 0));
        var cur = ui.layers.querySelector('.is-current');
        if (cur) {
            cur.scrollIntoView({ block: 'nearest' });
        }
    }

    function layerList(selector, depth) {
        var ul = h('ul', { 'class': 'wnvc-tree', role: depth ? 'group' : 'tree' });
        var items = tree.kids[selector];
        if (!items) {
            ul.appendChild(h('li', { 'class': 'wnvc-tree-msg', text: 'A carregar…' }));
            return ul;
        }
        if (!items.length) {
            ul.appendChild(h('li', { 'class': 'wnvc-tree-msg', text: 'Sem elementos visíveis.' }));
            return ul;
        }
        items.forEach(function (it) {
            var open = !!tree.open[it.selector];
            var current = state.sel && state.sel.selector === it.selector;
            var li = h('li', { role: 'treeitem', 'aria-expanded': it.kids ? String(open) : null });
            var row = h('div', { 'class': 'wnvc-tree-row' + (current ? ' is-current' : '') });
            row.style.paddingLeft = (4 + depth * 14) + 'px';

            var tog = h('button', { type: 'button', 'class': 'wnvc-tree-tog', 'aria-label': open ? 'Fechar' : 'Abrir', tabindex: '-1' });
            tog.textContent = it.kids ? (open ? '▾' : '▸') : '';
            tog.disabled = !it.kids;
            tog.addEventListener('click', function () {
                tree.open[it.selector] = !open;
                if (!open) {
                    requestKids(it.selector);
                }
                drawTree();
            });

            var lab = h('button', { type: 'button', 'class': 'wnvc-tree-label' }, [
                h('span', { 'class': 'wnvc-tree-name', text: it.name }),
                it.cls ? h('span', { 'class': 'wnvc-tree-cls', text: '.' + it.cls }) : null,
                it.text ? h('span', { 'class': 'wnvc-tree-text', text: it.text }) : null
            ]);
            lab.addEventListener('click', function () {
                api.previewer.send('wnvc-select-path', it.selector);
            });
            lab.addEventListener('dblclick', function () {
                state.tab = 'content';
                api.previewer.send('wnvc-select-path', it.selector);
            });

            row.addEventListener('mouseenter', function () {
                api.previewer.send('wnvc-hover-path', it.selector);
            });
            row.addEventListener('mouseleave', function () {
                api.previewer.send('wnvc-hover-path', null);
            });

            row.appendChild(tog);
            row.appendChild(lab);
            li.appendChild(row);
            if (it.kids && open) {
                li.appendChild(layerList(it.selector, depth + 1));
            }
            ul.appendChild(li);
        });
        return ul;
    }

    /* ── Separador HTML ─────────────────────────────────────────────── */

    function renderHtml() {
        var area = h('textarea', { 'class': 'wnvc-code', spellcheck: 'false', 'aria-label': 'HTML do elemento' });
        area.value = state.draft;
        var msg = h('p', { 'class': 'wnvc-hint' });
        area.addEventListener('input', function () {
            if (!parse(area.value)) {
                msg.textContent = 'O HTML tem de ser um único elemento.';
                msg.classList.add('is-error');
                return;
            }
            msg.textContent = '';
            msg.classList.remove('is-error');
            update(area.value, true);
        });
        ui.body.appendChild(area);
        ui.body.appendChild(msg);
    }

    /* ── Alterações ─────────────────────────────────────────────────── */

    /** Guarda o rascunho e envia-o à pré-visualização (com debounce). */
    function update(html, keepForm) {
        state.draft = html;
        window.clearTimeout(state.timer);
        state.timer = window.setTimeout(function () {
            push(html, keepForm);
        }, 120);
    }

    function push(html) {
        if (!state.sel) {
            return;
        }
        var edit = currentEdit();
        if (!edit) {
            var tpl = state.scope === 'type' && canTemplate();
            edit = { s: state.sel.selector, cur: state.sel.selector, html: html, tpl: tpl, h: state.sel.sig };
            state.edits.push(edit);
        }
        edit.html = html;
        state.pendingEdit = edit;
        api.previewer.send('wnvc-apply', { selector: state.sel.selector, html: html });
        setStatus('Editado', 'edited');
        ui.reset.hidden = false;
    }

    /* ── Configuração do Personalizar (changeset) ───────────────────── */

    function fnv(str) {
        var x = 0x811c9dc5;
        for (var i = 0; i < str.length; i++) {
            x ^= str.charCodeAt(i);
            x = Math.imul(x, 0x01000193) >>> 0;
        }
        return x.toString(36);
    }

    /** Encontra a configuração desta página (publicada ou só no rascunho) ou escolhe uma chave nova. */
    function keyForPath(path) {
        var found = '';
        api.each(function (setting, id) {
            var m = /^wnvc_edits\[([a-z0-9]+)\]$/.exec(id);
            var v = setting.get();
            if (m && !found && v && v.path === path) {
                found = m[1];
            }
        });
        return found || fnv(path);
    }

    function setting(key) {
        var id = 'wnvc_edits[' + (key || state.key) + ']';
        if (!api.has(id)) {
            api.create(id, id, {}, { transport: 'postMessage', previewer: api.previewer });
        }
        return api(id);
    }

    /** Escreve as edições da página na configuração: fica no rascunho até Publicar. */
    function saveSetting() {
        if (!state.key) {
            return;
        }
        setting().set({
            path: state.path,
            edits: state.edits.filter(function (e) {
                return !e.tpl;
            }).map(function (e) {
                return { s: e.s, html: e.html };
            })
        });
        if (state.tplKey) {
            setting(state.tplKey).set({
                path: '@single:' + state.single,
                edits: state.edits.filter(function (e) {
                    return e.tpl;
                }).map(function (e) {
                    return { s: e.s, html: e.html, h: e.h };
                })
            });
        }
    }

    /* ── Âmbito: só esta página ou todos os singles do tipo ─────────── */

    function canTemplate() {
        return !!(state.single && CFG.canTemplate && state.sel && !state.sel.postField);
    }

    function renderScope() {
        if (!state.single || !CFG.canTemplate) {
            return;
        }
        var edit = currentEdit();
        var value = edit ? (edit.tpl ? 'type' : 'page') : state.scope;
        var sel = h('select', { 'class': 'wnvc-input' }, [
            h('option', { value: 'page', text: 'Só esta página' }),
            h('option', { value: 'type', text: 'Todos os singles de ' + (state.label || state.single) })
        ]);
        sel.value = canTemplate() ? value : 'page';
        sel.disabled = !canTemplate();
        sel.addEventListener('change', function () {
            state.scope = sel.value;
            var e = currentEdit();
            if (e) {
                // Muda o âmbito de uma edição já feita: passa para a outra configuração.
                e.tpl = sel.value === 'type';
                e.h = e.h || state.sel.sig;
                saveSetting();
            }
            render();
        });
        var box = h('div', { 'class': 'wnvc-scope' }, [field('Aplicar a', sel)]);
        if (state.sel.postField) {
            box.appendChild(h('p', { 'class': 'wnvc-hint', text: 'Este bloco mostra o título ou a imagem deste post, por isso só pode ser alterado nesta página. Para os dados do post use a secção Post.' }));
        } else if (sel.value === 'type') {
            box.appendChild(h('p', { 'class': 'wnvc-hint', text: 'Aplica-se nos singles onde este elemento é igual ao desta página.' }));
        }
        ui.body.appendChild(box);
    }

    function resetElement() {
        var edit = currentEdit();
        if (!edit) {
            return;
        }
        state.edits.splice(state.edits.indexOf(edit), 1);
        state.pendingEdit = null;
        saveSetting();
        // O servidor volta a desenhar a página sem esta edição (e com as restantes).
        state.reselect = edit.s;
        state.sel = null;
        render();
        api.previewer.refresh();
    }

    /* ── Mensagens da pré-visualização ──────────────────────────────── */

    function bindPreview() {
        api.previewer.bind('wnvc-ready', function (info) {
            info = info || {};
            state.alive = true;
            if (!info.ping) {
                resetTree();
            }
            ui.toggle.classList.remove('is-error');
            ui.toggle.title = 'Editor visual: selecionar e editar elementos';
            // Resposta a um ping com a mesma página: não perde a seleção atual.
            if (info.ping && state.path && info.path === state.path) {
                api.previewer.send('wnvc-mode', state.on);
                return;
            }
            var prev = state.sel ? state.sel.selector : state.reselect;
            state.reselect = '';

            // Página carregada (ou recarregada): as edições já vêm aplicadas pelo servidor.
            state.path = info.path || '/';
            state.key = keyForPath(state.path);
            state.single = info.single || null;
            state.label = info.label || '';
            state.tplKey = state.single ? keyForPath('@single:' + state.single) : '';
            function listOf(key) {
                var v = key && api.has('wnvc_edits[' + key + ']') ? api('wnvc_edits[' + key + ']').get() : null;
                return v && Array.isArray(v.edits) ? v.edits : [];
            }
            // Mesma ordem do servidor: modelo primeiro, depois a página.
            var list = listOf(state.tplKey).map(function (e) {
                return Object.assign({ tpl: true }, e);
            }).concat(listOf(state.key));
            var applied = Array.isArray(info.applied) ? info.applied : [];
            state.edits = list.map(function (e, i) {
                return { s: e.s, html: e.html, h: e.h, tpl: !!e.tpl, cur: applied[i] || e.s };
            });

            api.previewer.send('wnvc-mode', state.on);
            state.sel = null;
            render();
            if (state.on && prev) {
                api.previewer.send('wnvc-select-path', prev);
            }
        });

        api.previewer.bind('wnvc-children-result', function (res) {
            if (!res) {
                return;
            }
            delete tree.pending[res.selector];
            tree.kids[res.selector] = res.items || [];
            if (state.tab === 'layers') {
                drawTree();
            }
        });

        api.previewer.bind('wnvc-select', function (data) {
            state.sel = data;
            state.draft = data ? data.html : '';
            state.pendingEdit = null;
            state.post = null;
            resetStyle();
            render();
            if (data && data.post && CFG.ajaxUrl) {
                resolvePost(data.post).then(function (post) {
                    if (state.sel === data && post) {
                        state.post = post;
                        if (state.tab === 'content') {
                            render();
                        }
                    }
                });
            }
        });

        api.previewer.bind('wnvc-applied', function (res) {
            if (!res || !res.ok) {
                setStatus(res && res.error ? res.error : 'Não foi possível aplicar.', 'error');
                return;
            }
            // A tag pode ter mudado: atualiza o seletor do elemento e da edição.
            resetTree();
            if (state.pendingEdit) {
                state.pendingEdit.cur = res.selector;
                state.pendingEdit = null;
                saveSetting();
            }
            if (state.sel) {
                state.sel.selector = res.selector;
                state.sel.crumb = res.crumb;
                renderCrumb();
            }
        });
    }

    api.bind('ready', function () {
        build();
        bindPreview();
        if (api.previewedDevice) {
            api.previewedDevice.bind(function () {
                if (state.sel && state.tab === 'style') {
                    render();
                }
            });
        }
    });
})(window.wp && window.wp.customize);
