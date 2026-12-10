<?php
/**
 * Plugin Name:       Live Editor no Personalizar
 * Description:       Transforma o Personalizar clássico num editor visual: selecione elementos na pré-visualização e edite-os num painel de propriedades à direita. As alterações ficam em rascunho até Publicar.
 * Version:           0.3.0
 * Requires at least: 5.8
 * Requires PHP:      7.4
 * Author:            Divulgue Web
 * License:           GPL-2.0-or-later
 * Text Domain:       wp-live-editor-customizer
 */

if (!defined('ABSPATH')) {
    exit;
}

define('WNVC_VERSION', '0.3.0');
define('WNVC_URL', plugin_dir_url(__FILE__));
define('WNVC_DIR', plugin_dir_path(__FILE__));

final class WNVC_Plugin {

    /** Opção com as edições publicadas: [ chave => [ 'path' => '/x', 'edits' => [ ['s' => seletor, 'html' => ...] ] ] ]. */
    const OPTION = 'wnvc_edits';

    const MAX_EDITS    = 200;
    const MAX_HTML     = 200000;
    const SETTING_RE   = '/^wnvc_edits\[([a-z0-9]{1,20})\]$/';
    const SELECTOR_RE  = '/^body(?:\s*>\s*[a-z][a-z0-9-]*(?::nth-of-type\(\d{1,6}\))?)+$/';

    public static function init(): void {
        add_action('customize_register', [__CLASS__, 'register_settings']);
        add_filter('customize_dynamic_setting_args', [__CLASS__, 'dynamic_setting_args'], 10, 2);

        add_action('customize_controls_enqueue_scripts', [__CLASS__, 'enqueue_controls']);
        add_action('customize_preview_init', [__CLASS__, 'enqueue_preview']);

        // Aplica as edições publicadas para todos os visitantes (e as do rascunho na pré-visualização).
        add_action('wp_enqueue_scripts', [__CLASS__, 'enqueue_runtime'], 20);
    }

    /** Versão do ficheiro: muda sempre que o ficheiro muda (evita cópias antigas em cache). */
    private static function ver(string $file): string {
        $mtime = @filemtime(WNVC_DIR . 'assets/' . $file);
        return WNVC_VERSION . ($mtime ? '.' . $mtime : '');
    }

    private static function can_use(): bool {
        return (bool) apply_filters('wnvc_user_can_edit', current_user_can('customize') && current_user_can('edit_theme_options'));
    }

    /* ---------------------------------------------------------------------
     * Configurações do Personalizar (uma por página)
     * ------------------------------------------------------------------ */

    private static function setting_args(): array {
        return [
            'type'              => 'option',
            'capability'        => 'edit_theme_options',
            'transport'         => 'postMessage',
            'default'           => [],
            'sanitize_callback' => [__CLASS__, 'sanitize_entry'],
        ];
    }

    public static function register_settings(WP_Customize_Manager $wp_customize): void {
        $saved = get_option(self::OPTION, []);
        if (!is_array($saved)) {
            return;
        }
        foreach (array_keys($saved) as $key) {
            if (preg_match('/^[a-z0-9]{1,20}$/', (string) $key)) {
                $wp_customize->add_setting(self::OPTION . '[' . $key . ']', self::setting_args());
            }
        }
    }

    /** Páginas novas: a configuração é criada pelo JavaScript e reconhecida aqui. */
    public static function dynamic_setting_args($args, string $id) {
        if (preg_match(self::SETTING_RE, $id)) {
            return self::setting_args();
        }
        return $args;
    }

    public static function normalize_path(string $path): string {
        $path = '/' . ltrim($path, '/');
        $path = (string) preg_replace('#/+#', '/', $path);
        if ($path !== '/') {
            $path = rtrim($path, '/');
        }
        return $path === '' ? '/' : $path;
    }

    public static function sanitize_entry($value) {
        if (is_string($value)) {
            $value = json_decode($value, true);
        }
        if (!is_array($value)) {
            return [];
        }

        $path  = isset($value['path']) && is_string($value['path']) ? self::normalize_path($value['path']) : '';
        $edits = isset($value['edits']) && is_array($value['edits']) ? $value['edits'] : [];
        if ($path === '' || strlen($path) > 500) {
            return [];
        }

        $clean = [];
        foreach (array_slice($edits, 0, self::MAX_EDITS) as $edit) {
            if (!is_array($edit)) {
                continue;
            }
            $s    = isset($edit['s']) && is_string($edit['s']) ? trim($edit['s']) : '';
            $html = isset($edit['html']) && is_string($edit['html']) ? $edit['html'] : '';
            if ($s === '' || strlen($s) > 2000 || !preg_match(self::SELECTOR_RE, $s)) {
                continue;
            }
            if ($html === '' || strlen($html) > self::MAX_HTML) {
                continue;
            }
            $clean[] = ['s' => $s, 'html' => self::sanitize_html($html)];
        }

        return ['path' => $path, 'edits' => $clean];
    }

    private static function sanitize_html(string $html): string {
        if (current_user_can('unfiltered_html')) {
            // Mesmo com unfiltered_html, scripts e handlers de eventos ficam de fora:
            // o editor é visual, não um sítio para injetar código.
            $html = (string) preg_replace('#<script\b[^>]*>.*?</script>#is', '', $html);
            $html = (string) preg_replace('#\son[a-z]+\s*=\s*("[^"]*"|\'[^\']*\'|[^\s>]+)#i', '', $html);
            return $html;
        }
        return wp_kses_post($html);
    }

    /* ---------------------------------------------------------------------
     * Site: aplicar edições
     * ------------------------------------------------------------------ */

    private static function current_path(): string {
        $uri  = isset($_SERVER['REQUEST_URI']) ? (string) $_SERVER['REQUEST_URI'] : '/';
        $path = wp_parse_url($uri, PHP_URL_PATH);
        return self::normalize_path(is_string($path) ? $path : '/');
    }

    private static function edits_for_path(string $path): array {
        // Na pré-visualização, get_option devolve já os valores do rascunho.
        $all = get_option(self::OPTION, []);
        if (!is_array($all)) {
            return [];
        }
        foreach ($all as $entry) {
            if (is_array($entry) && isset($entry['path']) && $entry['path'] === $path && !empty($entry['edits'])) {
                return array_values($entry['edits']);
            }
        }
        return [];
    }

    public static function enqueue_runtime(): void {
        if (is_admin() || is_feed() || is_embed()) {
            return;
        }
        $edits = self::edits_for_path(self::current_path());
        if (!$edits) {
            return;
        }
        wp_enqueue_script('wnvc-runtime', WNVC_URL . 'assets/runtime.js', [], self::ver('runtime.js'), true);
        wp_add_inline_script('wnvc-runtime', 'window.WNVC_EDITS=' . wp_json_encode($edits) . ';', 'before');
    }

    /* ---------------------------------------------------------------------
     * Personalizar
     * ------------------------------------------------------------------ */

    public static function enqueue_controls(): void {
        if (!self::can_use()) {
            return;
        }

        // Biblioteca de Média para trocar imagens a partir do painel.
        wp_enqueue_media();
        wp_enqueue_style('wnvc-controls', WNVC_URL . 'assets/controls.css', [], self::ver('controls.css'));
        wp_enqueue_script('wnvc-controls', WNVC_URL . 'assets/controls.js', ['customize-controls'], self::ver('controls.js'), true);
        wp_localize_script('wnvc-controls', 'WNVC', [
            'canCss'     => current_user_can('edit_css'),
            'cssSetting' => 'custom_css[' . get_stylesheet() . ']',
        ]);
    }

    public static function enqueue_preview(): void {
        if (!self::can_use()) {
            return;
        }

        add_action('wp_enqueue_scripts', static function (): void {
            wp_enqueue_style('wnvc-preview', WNVC_URL . 'assets/preview.css', [], self::ver('preview.css'));
            wp_enqueue_script('wnvc-preview', WNVC_URL . 'assets/preview.js', ['customize-preview'], self::ver('preview.js'), true);
        });
    }
}

WNVC_Plugin::init();
