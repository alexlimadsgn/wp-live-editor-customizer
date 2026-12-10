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

        ui.tabs = ['content', 'style', 'html'].map(function (name) {
            return h('button', {
                type: 'button',
                role: 'tab',
                'class': 'wnvc-tab',
                'data-tab': name,
                text: { content: 'Conteúdo', style: 'Style', html: 'HTML' }[name]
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
            state.sel = null;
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
        document.body.classList.toggle('wnvc-open', state.on && !!state.sel);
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

        if (!state.sel) {
            ui.body.appendChild(h('div', { 'class': 'wnvc-empty' }, [
                h('span', { 'class': 'dashicons dashicons-move', 'aria-hidden': 'true' }),
                h('p', { text: 'Clique num elemento da pré-visualização para ver e editar as suas propriedades.' }),
                h('p', { 'class': 'wnvc-hint', text: 'Esc limpa a seleção. Os links não navegam enquanto o editor está ativo.' })
            ]));
            return;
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

    function renderContent() {
        var el = parse(state.draft);
        if (!el) {
            ui.body.appendChild(h('div', { 'class': 'wnvc-empty' }, [h('p', { text: 'Este elemento não pode ser lido. Use o separador HTML.' })]));
            return;
        }

        var tag = el.tagName;
        var form = h('div', { 'class': 'wnvc-form' });

        form.appendChild(h('p', { 'class': 'wnvc-kind', text: kindLabel(el) }));

        function commit() {
            update(el.outerHTML);
        }

        if (isTextual(el)) {
            var area = h('textarea', { 'class': 'wnvc-input wnvc-text', rows: 4 });
            area.value = el.innerHTML.trim();
            area.addEventListener('input', function () {
                el.innerHTML = area.value;
                commit();
            });
            form.appendChild(field('Texto', area, 'Pode usar <strong>, <em>, <a> e <br>.'));
        }

        if (tag === 'A') {
            form.appendChild(field('Link (URL)', textInput(el.getAttribute('href'), function (v) {
                el.setAttribute('href', v);
                commit();
            }, { placeholder: 'https://' })));

            var blank = h('input', { type: 'checkbox' });
            blank.checked = el.getAttribute('target') === '_blank';
            blank.addEventListener('change', function () {
                if (blank.checked) {
                    el.setAttribute('target', '_blank');
                    el.setAttribute('rel', 'noopener');
                } else {
                    el.removeAttribute('target');
                }
                commit();
            });
            form.appendChild(h('label', { 'class': 'wnvc-check' }, [blank, ' Abrir num novo separador']));
        }

        if (tag === 'IMG') {
            var preview = h('img', { 'class': 'wnvc-thumb', alt: '', src: el.getAttribute('src') || '' });
            form.appendChild(preview);
            form.appendChild(field('Imagem (URL)', textInput(el.getAttribute('src'), function (v) {
                el.setAttribute('src', v);
                el.removeAttribute('srcset');
                el.removeAttribute('sizes');
                preview.src = v;
                commit();
            })));
            if (window.wp && window.wp.media) {
                var pick = h('button', { type: 'button', 'class': 'button', text: 'Escolher da Biblioteca de Média' });
                pick.addEventListener('click', function () {
                    var frame = window.wp.media({ title: 'Escolher imagem', library: { type: 'image' }, multiple: false });
                    frame.on('select', function () {
                        var a = frame.state().get('selection').first().toJSON();
                        el.setAttribute('src', a.url);
                        el.removeAttribute('srcset');
                        el.removeAttribute('sizes');
                        if (a.alt && !el.getAttribute('alt')) {
                            el.setAttribute('alt', a.alt);
                        }
                        commit();
                        render();
                    });
                    frame.open();
                });
                form.appendChild(pick);
            }
            form.appendChild(field('Texto alternativo', textInput(el.getAttribute('alt'), function (v) {
                el.setAttribute('alt', v);
                commit();
            }), 'Descreve a imagem para leitores de ecrã e motores de busca.'));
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

    function kindLabel(el) {
        var t = el.tagName;
        if (/^H[1-6]$/.test(t)) {
            return 'Título · <' + t.toLowerCase() + '>';
        }
        var names = { A: 'Link', IMG: 'Imagem', P: 'Parágrafo', BUTTON: 'Botão', UL: 'Lista', OL: 'Lista', LI: 'Item de lista', SECTION: 'Secção', HEADER: 'Cabeçalho', FOOTER: 'Rodapé', NAV: 'Navegação', DIV: 'Bloco', SPAN: 'Texto' };
        return (names[t] || 'Elemento') + ' · <' + t.toLowerCase() + '>';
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
        state.scope = '';
    }

    function cssSetting() {
        return CFG.canCss && CFG.cssSetting && api.has(CFG.cssSetting) ? api(CFG.cssSetting) : null;
    }

    /** Lê as regras do bloco gerido dentro do CSS adicional: { seletor: { prop: valor } }. */
    function readRules() {
        var s = cssSetting();
        var css = s ? String(s.get() || '') : '';
        var a = css.indexOf('/* wnvc:start');
        var b = css.indexOf(CSS_END);
        var rules = {};
        if (a === -1 || b === -1 || b < a) {
            return rules;
        }
        var block = css.slice(css.indexOf('*/', a) + 2, b);
        var re = /([^{}]+)\{([^}]*)\}/g;
        var m;
        while ((m = re.exec(block))) {
            var sel = m[1].trim().replace(/^:root\s+/, '');
            var decls = rules[sel] = rules[sel] || {};
            m[2].split(';').forEach(function (d) {
                var i = d.indexOf(':');
                if (i > 0) {
                    decls[d.slice(0, i).trim()] = d.slice(i + 1).trim();
                }
            });
        }
        return rules;
    }

    /** Reescreve o bloco gerido; o CSS manual fora do bloco fica intacto. */
    function writeRules(rules) {
        var s = cssSetting();
        if (!s) {
            return;
        }
        var css = String(s.get() || '');
        var lines = [];
        Object.keys(rules).forEach(function (sel) {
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
        if (!state.scope || !targets.some(function (t) { return t.value === state.scope; })) {
            state.scope = targets[0].value;
        }
        var scope = state.scope;
        var rules = scope === 'inline' ? null : readRules();
        var comp = (state.sel && state.sel.computed) || {};

        var wrap = h('div', { 'class': 'wnvc-form wnvc-style' });

        var sel = h('select', { 'class': 'wnvc-input' });
        targets.forEach(function (t) {
            var o = h('option', { value: t.value, text: t.label });
            o.selected = t.value === scope;
            sel.appendChild(o);
        });
        sel.addEventListener('change', function () {
            state.scope = sel.value;
            render();
        });
        wrap.appendChild(field('Aplicar a', sel, scope === 'inline'
            ? 'Grava no atributo style deste elemento, nesta página.'
            : 'Grava no CSS adicional do tema: vale para todos os elementos com ' + scope + ' no site.'));

        function current(prop) {
            if (scope === 'inline') {
                return el.style.getPropertyValue(prop) || '';
            }
            return (rules[scope] && rules[scope][prop]) || '';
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
            rules = readRules();
            rules[scope] = rules[scope] || {};
            if (value) {
                rules[scope][prop] = value;
            } else {
                delete rules[scope][prop];
                if (!Object.keys(rules[scope]).length) {
                    delete rules[scope];
                }
            }
            writeRules(rules);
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
            edit = { s: state.sel.selector, cur: state.sel.selector, html: html };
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

    function setting() {
        var id = 'wnvc_edits[' + state.key + ']';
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
            edits: state.edits.map(function (e) {
                return { s: e.s, html: e.html };
            })
        });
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
            var value = api.has('wnvc_edits[' + state.key + ']') ? api('wnvc_edits[' + state.key + ']').get() : null;
            var list = value && Array.isArray(value.edits) ? value.edits : [];
            var applied = Array.isArray(info.applied) ? info.applied : [];
            state.edits = list.map(function (e, i) {
                return { s: e.s, html: e.html, cur: applied[i] || e.s };
            });

            api.previewer.send('wnvc-mode', state.on);
            state.sel = null;
            render();
            if (state.on && prev) {
                api.previewer.send('wnvc-select-path', prev);
            }
        });

        api.previewer.bind('wnvc-select', function (data) {
            state.sel = data;
            state.draft = data ? data.html : '';
            state.pendingEdit = null;
            resetStyle();
            render();
        });

        api.previewer.bind('wnvc-applied', function (res) {
            if (!res || !res.ok) {
                setStatus(res && res.error ? res.error : 'Não foi possível aplicar.', 'error');
                return;
            }
            // A tag pode ter mudado: atualiza o seletor do elemento e da edição.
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
    });
})(window.wp && window.wp.customize);
