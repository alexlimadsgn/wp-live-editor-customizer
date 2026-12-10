/**
 * Live Editor no Personalizar — aplica as edições guardadas desta página.
 *
 * Carregado no rodapé, para visitantes e na pré-visualização do Personalizar
 * (onde os dados já incluem o rascunho). Cada edição substitui o elemento do
 * seletor pelo HTML guardado, pela ordem em que foram feitas.
 */
(function () {
    'use strict';

    var edits = window.WNVC_EDITS;
    if (!Array.isArray(edits) || !edits.length) {
        return;
    }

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

    // Assinatura do elemento original (igual a preview.js): tag + texto.
    function sig(el) {
        var str = el.tagName + '|' + (el.textContent || '').replace(/\s+/g, ' ').trim();
        var x = 0x811c9dc5;
        for (var i = 0; i < str.length; i++) {
            x ^= str.charCodeAt(i);
            x = Math.imul(x, 0x01000193) >>> 0;
        }
        return x.toString(36);
    }

    // Seletor atual de cada edição depois de aplicada (null se não encontrou o elemento).
    var applied = [];

    edits.forEach(function (edit) {
        var el = null;
        try {
            el = document.querySelector(edit.s);
        } catch (e) {
            el = null;
        }
        // Edições de modelo só onde o elemento é igual ao original deste tipo de página.
        if (!el || !el.parentNode || (edit.h && sig(el) !== edit.h)) {
            applied.push(null);
            return;
        }
        var tpl = document.createElement('template');
        tpl.innerHTML = edit.html;
        var next = tpl.content.firstElementChild;
        if (!next) {
            applied.push(null);
            return;
        }
        el.parentNode.replaceChild(next, el);
        applied.push(selectorFor(next));
    });

    window.WNVC_APPLIED = applied;
})();
