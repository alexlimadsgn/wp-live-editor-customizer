/**
 * Live Editor no Personalizar — pré-visualização (iframe).
 *
 * Mostra contornos ao passar o rato, seleciona elementos ao clicar e aplica
 * as alterações enviadas pelo painel de propriedades. Comunica com a janela
 * do Personalizar através de wp.customize.preview (postMessage).
 */
(function (api) {
    'use strict';

    // api.preview só existe depois do arranque do Personalizar (DOM pronto):
    // aqui basta haver wp.customize.
    if (!api) {
        return;
    }

    var state = {
        on: false,
        hover: null,
        selected: null
    };

    var ui = {};

    /* ── Utilidades ─────────────────────────────────────────────────── */

    function isOwn(el) {
        return !!(el && el.closest && el.closest('#wnvc-ui'));
    }

    function isEditable(el) {
        if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) {
            return false;
        }
        if (isOwn(el)) {
            return false;
        }
        // Atalhos de edição do próprio Personalizar e barra de administração.
        if (el.closest('.customize-partial-edit-shortcut, #wpadminbar')) {
            return false;
        }
        var tag = el.tagName;
        return tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'LINK' && tag !== 'META' && tag !== 'NOSCRIPT';
    }

    /** Caminho estável: body > tag:nth-of-type(n) > … */
    function selectorFor(el) {
        var parts = [];
        while (el && el.nodeType === 1 && el !== document.body) {
            var i = 1;
            var sib = el;
            while ((sib = sib.previousElementSibling)) {
                if (sib.tagName === el.tagName) {
                    i++;
                }
            }
            parts.unshift(el.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
            el = el.parentElement;
        }
        return parts.length ? 'body > ' + parts.join(' > ') : 'body';
    }

    function find(selector) {
        try {
            return document.querySelector(selector);
        } catch (e) {
            return null;
        }
    }

    function label(el) {
        var name = el.tagName.toLowerCase();
        if (el.id) {
            return name + '#' + el.id;
        }
        var cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(function (c) {
            return c && c.indexOf('wnvc-') !== 0;
        });
        return cls.length ? name + '.' + cls[0] : name;
    }

    function crumb(el) {
        var list = [];
        for (var n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
            list.unshift({ selector: selectorFor(n), label: label(n) });
        }
        return list;
    }

    /* ── Contornos ──────────────────────────────────────────────────── */

    function buildUI() {
        var root = document.createElement('div');
        root.id = 'wnvc-ui';
        root.innerHTML =
            '<div class="wnvc-box wnvc-hover"><span class="wnvc-tag"></span></div>' +
            '<div class="wnvc-box wnvc-selected"><span class="wnvc-tag"></span></div>';
        // Fora do <body>: não altera o nth-of-type dos elementos da página.
        document.documentElement.appendChild(root);
        ui.root = root;
        ui.hover = root.querySelector('.wnvc-hover');
        ui.selected = root.querySelector('.wnvc-selected');
    }

    function place(box, el) {
        if (!el || !document.contains(el)) {
            box.classList.remove('is-visible');
            return;
        }
        var r = el.getBoundingClientRect();
        box.style.transform = 'translate(' + r.left + 'px,' + r.top + 'px)';
        box.style.width = Math.max(0, r.width) + 'px';
        box.style.height = Math.max(0, r.height) + 'px';
        box.querySelector('.wnvc-tag').textContent = label(el);
        box.classList.toggle('is-top', r.top < 22);
        box.classList.add('is-visible');
    }

    function sync() {
        if (!state.on) {
            return;
        }
        place(ui.hover, state.hover && state.hover !== state.selected ? state.hover : null);
        place(ui.selected, state.selected);
    }

    /* ── Seleção ────────────────────────────────────────────────────── */

    // Propriedades lidas para mostrar como valor de referência na aba Style.
    var STYLE_PROPS = ['display', 'flex-direction', 'justify-content', 'align-items', 'gap', 'margin', 'padding',
        'width', 'max-width', 'height', 'min-height', 'font-family', 'font-size', 'font-weight', 'line-height',
        'letter-spacing', 'text-align', 'text-transform', 'color', 'background-color', 'background-image',
        'border', 'border-radius', 'box-shadow', 'opacity'];

    function computed(el) {
        var cs = window.getComputedStyle(el);
        var out = {};
        STYLE_PROPS.forEach(function (p) {
            out[p] = cs.getPropertyValue(p);
        });
        return out;
    }

    var MEDIA = 'img,svg,video,picture,iframe,canvas,input,button,select,textarea';

    function bgUrl(el) {
        var m = /url\(["']?([^"')]+)["']?\)/.exec(window.getComputedStyle(el).backgroundImage || '');
        return m ? m[1] : '';
    }

    /**
     * Camadas decorativas (gradientes, sombras, máscaras posicionadas por cima de cards)
     * não têm nada para editar: a seleção passa para o bloco que as contém.
     */
    function isDecorative(el) {
        if (!el || el.nodeType !== 1 || el.matches(MEDIA) || el.querySelector(MEDIA)) {
            return false;
        }
        if ((el.textContent || '').trim() !== '' || bgUrl(el)) {
            return false;
        }
        var pos = window.getComputedStyle(el).position;
        return pos === 'absolute' || pos === 'fixed';
    }

    function pick(el) {
        while (el && el !== document.body && (isDecorative(el) || !isEditable(el))) {
            el = el.parentElement;
        }
        return el && el !== document.body && isEditable(el) ? el : null;
    }

    /** Imagens de fundo (CSS) do elemento e descendentes, pela ordem de querySelectorAll('*'); -1 = o próprio. */
    function backgrounds(el) {
        var out = [];
        var own = bgUrl(el);
        if (own) {
            out.push({ i: -1, url: own });
        }
        var all = el.querySelectorAll('*');
        for (var i = 0; i < all.length && out.length < 40; i++) {
            var u = bgUrl(all[i]);
            if (u) {
                out.push({ i: i, url: u });
            }
        }
        return out;
    }

    /**
     * Post por trás do elemento: classe post-ID (post_class()) num antepassado,
     * ou o link do card (o próprio, um antepassado, ou o único link do bloco).
     */
    function postRef(el) {
        for (var n = el; n && n !== document.body; n = n.parentElement) {
            var m = /(?:^|\s)post-(\d+)(?:\s|$)/.exec(typeof n.className === 'string' ? n.className : '');
            if (m) {
                return { id: parseInt(m[1], 10) };
            }
        }
        var a = el.closest('a[href]');
        if (!a) {
            var inner = el.querySelectorAll('a[href]');
            if (inner.length) {
                a = inner[0];
            }
        }
        if (!a) {
            // Card cujo link está num irmão: sobe até encontrar um bloco com um único link.
            for (var p = el.parentElement, i = 0; p && p !== document.body && i < 4; p = p.parentElement, i++) {
                var links = p.querySelectorAll('a[href]');
                if (links.length === 1) {
                    a = links[0];
                    break;
                }
                if (links.length > 1) {
                    break;
                }
            }
        }
        if (a && a.host === location.host && !/^#/.test(a.getAttribute('href') || '')) {
            // O Personalizar acrescenta parâmetros próprios aos links da pré-visualização.
            var u = new URL(a.href);
            ['customize_changeset_uuid', 'customize_theme', 'customize_messenger_channel', 'customize_autosaved'].forEach(function (k) {
                u.searchParams.delete(k);
            });
            u.hash = '';
            return { href: u.toString() };
        }
        return null;
    }

    /* ── Camadas: filhos de um elemento para a árvore do painel ─────── */

    var NAMES = {
        HEADER: 'Cabeçalho', FOOTER: 'Rodapé', NAV: 'Navegação', MAIN: 'Conteúdo principal', SECTION: 'Secção',
        ARTICLE: 'Item', ASIDE: 'Barra lateral', P: 'Parágrafo', A: 'Link', IMG: 'Imagem', PICTURE: 'Imagem',
        FIGURE: 'Imagem', UL: 'Lista', OL: 'Lista', LI: 'Item de lista', BUTTON: 'Botão', FORM: 'Formulário',
        INPUT: 'Campo', TEXTAREA: 'Campo', SELECT: 'Campo', VIDEO: 'Vídeo', IFRAME: 'Incorporado', SVG: 'Ícone',
        BLOCKQUOTE: 'Citação', TABLE: 'Tabela', SPAN: 'Texto', STRONG: 'Texto', EM: 'Texto', SMALL: 'Texto', LABEL: 'Rótulo'
    };

    function niceName(el) {
        var t = el.tagName.toUpperCase();
        if (/^H[1-6]$/.test(t)) {
            return 'Título ' + t.charAt(1);
        }
        return NAMES[t] || 'Bloco';
    }

    function snippet(el) {
        if (el.tagName === 'IMG') {
            return el.getAttribute('alt') || '';
        }
        var txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        return txt.length > 42 ? txt.slice(0, 42) + '…' : txt;
    }

    function visible(el) {
        return el.getClientRects().length > 0;
    }

    function layerChildren(el) {
        return Array.prototype.filter.call(el.children, function (c) {
            return isEditable(c) && !isDecorative(c) && visible(c);
        });
    }

    function childrenOf(selector) {
        var el = selector === 'body' ? document.body : find(selector);
        if (!el) {
            return null;
        }
        return layerChildren(el).slice(0, 300).map(function (c) {
            var cls = (c.getAttribute('class') || '').trim().split(/\s+/).filter(function (x) {
                return x && x.indexOf('wnvc-') !== 0;
            })[0] || '';
            return {
                selector: selectorFor(c),
                name: niceName(c),
                cls: cls,
                text: snippet(c),
                kids: layerChildren(c).length
            };
        });
    }

    /** Assinatura do elemento (igual a runtime.js): tag + texto. */
    function sig(el) {
        var str = el.tagName + '|' + (el.textContent || '').replace(/\s+/g, ' ').trim();
        var x = 0x811c9dc5;
        for (var i = 0; i < str.length; i++) {
            x ^= str.charCodeAt(i);
            x = Math.imul(x, 0x01000193) >>> 0;
        }
        return x.toString(36);
    }

    /** O bloco mostra dados próprios deste post (título ou imagem destacada)? */
    function hasPostField(el) {
        var ctx = window.WNVC_CTX || {};
        if (!ctx.single) {
            return false;
        }
        if (el.matches('.wp-post-image') || el.querySelector('.wp-post-image')) {
            return true;
        }
        var title = (ctx.title || '').replace(/\s+/g, ' ').trim();
        return title.length > 2 && (el.textContent || '').replace(/\s+/g, ' ').indexOf(title) !== -1;
    }

    function select(el) {
        state.selected = el;
        sync();
        api.preview.send('wnvc-select', el ? {
            selector: selectorFor(el),
            tag: el.tagName.toLowerCase(),
            html: el.outerHTML,
            crumb: crumb(el),
            computed: computed(el),
            backgrounds: backgrounds(el),
            post: postRef(el),
            sig: sig(el),
            postField: hasPostField(el)
        } : null);
    }

    function onMove(e) {
        state.hover = pick(e.target);
        sync();
    }

    function onLeave() {
        state.hover = null;
        sync();
    }

    function onClick(e) {
        if (!state.on || isOwn(e.target)) {
            return;
        }
        // Em modo de edição os cliques selecionam em vez de navegar.
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (e.type === 'click') {
            var el = pick(e.target);
            if (el) {
                select(el);
            }
        }
    }

    function onKey(e) {
        if (!state.on || !state.selected) {
            return;
        }
        if (e.key === 'Escape') {
            select(null);
        }
    }

    function setMode(on) {
        state.on = !!on;
        document.documentElement.classList.toggle('wnvc-active', state.on);
        if (!state.on) {
            state.hover = null;
            state.selected = null;
            ui.hover.classList.remove('is-visible');
            ui.selected.classList.remove('is-visible');
        }
    }

    /* ── Alterações vindas do painel ────────────────────────────────── */

    /**
     * Substitui o elemento pelo HTML recebido (um único elemento).
     * Devolve o novo seletor, que muda se a tag mudar.
     */
    function apply(data) {
        var el = find(data.selector);
        if (!el) {
            return { ok: false, error: 'Elemento não encontrado na pré-visualização.' };
        }

        var tpl = document.createElement('template');
        tpl.innerHTML = data.html || '';
        var nodes = Array.prototype.filter.call(tpl.content.childNodes, function (n) {
            return n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim() !== '');
        });
        if (nodes.length !== 1 || nodes[0].nodeType !== 1) {
            return { ok: false, error: 'O HTML tem de ser um único elemento.' };
        }

        var next = nodes[0];
        el.parentNode.replaceChild(next, el);

        if (state.selected === el) {
            state.selected = next;
        }
        if (state.hover === el) {
            state.hover = null;
        }
        sync();

        return { ok: true, selector: selectorFor(next), crumb: crumb(next) };
    }

    /* ── Arranque ───────────────────────────────────────────────────── */

    var started = false;

    function readyInfo() {
        var path = '/' + location.pathname.replace(/^\/+/, '').replace(/\/+/g, '/');
        if (path.length > 1) {
            path = path.replace(/\/+$/, '');
        }
        return {
            path: path,
            applied: Array.isArray(window.WNVC_APPLIED) ? window.WNVC_APPLIED : [],
            single: window.WNVC_CTX && window.WNVC_CTX.single ? window.WNVC_CTX.single : null,
            label: window.WNVC_CTX ? window.WNVC_CTX.label : ''
        };
    }

    function start() {
        if (started || !api.preview) {
            return;
        }
        started = true;
        buildUI();

        document.addEventListener('mousemove', function (e) {
            if (state.on) {
                onMove(e);
            }
        }, true);
        document.addEventListener('mouseleave', onLeave);
        // Captura: corre antes dos handlers do tema e do Personalizar.
        ['click', 'mousedown', 'mouseup', 'auxclick', 'submit'].forEach(function (type) {
            document.addEventListener(type, onClick, true);
        });
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('scroll', sync, true);
        window.addEventListener('resize', sync);

        api.preview.bind('wnvc-mode', setMode);
        api.preview.bind('wnvc-children', function (selector) {
            api.preview.send('wnvc-children-result', { selector: selector, items: childrenOf(selector) });
        });

        // Destaque de um elemento ao passar o rato na árvore de camadas.
        api.preview.bind('wnvc-hover-path', function (selector) {
            var el = selector ? find(selector) : null;
            state.hover = el && isEditable(el) ? el : null;
            sync();
        });

        api.preview.bind('wnvc-clear', function () {
            state.selected = null;
            sync();
        });

        // O painel pergunta se a pré-visualização está pronta (ex.: abriu antes de ela arrancar).
        api.preview.bind('wnvc-ping', function () {
            var info = readyInfo();
            info.ping = true;
            api.preview.send('wnvc-ready', info);
        });

        api.preview.bind('wnvc-select-path', function (selector) {
            var el = find(selector);
            if (el && isEditable(el)) {
                el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                select(el);
            }
        });

        api.preview.bind('wnvc-apply', function (data) {
            var res = apply(data || {});
            res.id = data && data.id;
            api.preview.send('wnvc-applied', res);
        });

        // Os contornos acompanham mudanças de layout (imagens a carregar, animações).
        if (window.ResizeObserver) {
            new ResizeObserver(sync).observe(document.body);
        }

        // As edições guardadas (e as do rascunho) já foram aplicadas pelo runtime no servidor.
        // O painel precisa do caminho da página e do seletor atual de cada edição.
        api.preview.send('wnvc-ready', readyInfo());
    }

    // O Personalizar dispara 'preview-ready' uma única vez. Se este script correr depois
    // (scripts adiados por plugins de cache/otimização), arranca logo.
    if (api.preview) {
        start();
    } else {
        api.bind('preview-ready', start);
        document.addEventListener('DOMContentLoaded', function () {
            window.setTimeout(start, 0);
        });
        window.addEventListener('load', start);
    }
})(window.wp && window.wp.customize);
