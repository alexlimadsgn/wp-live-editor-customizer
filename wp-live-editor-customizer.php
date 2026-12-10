<?php
/**
 * Plugin Name:       Live Editor no Personalizar
 * Description:       Transforma o Personalizar clássico num editor visual: selecione elementos na pré-visualização e edite-os num painel de propriedades à direita. As alterações ficam em rascunho até Publicar.
 * Version:           0.7.0
 * Requires at least: 5.8
 * Requires PHP:      7.4
 * Author:            Divulgue Web
 * License:           GPL-2.0-or-later
 * Text Domain:       wp-live-editor-customizer
 */

if (!defined('ABSPATH')) {
    exit;
}

define('WNVC_VERSION', '0.7.0');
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
        add_filter('customize_dynamic_setting_class', [__CLASS__, 'dynamic_setting_class'], 10, 3);
        add_action('wp_ajax_wnvc_resolve_post', [__CLASS__, 'ajax_resolve_post']);
        add_action('wp_ajax_wnvc_asset', [__CLASS__, 'ajax_asset']);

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

    /** Ficheiros do editor servidos pelo carregador (só utilizadores com sessão iniciada). */
    const EDITOR_ASSETS = ['controls.js', 'controls.css', 'preview.js', 'preview.css'];

    /**
     * Endereço dos ficheiros do editor.
     *
     * Alguns servidores (ex.: nginx com cache no cPanel) guardam .js/.css estáticos durante
     * semanas e ignoram o ?ver=, por isso uma atualização do plugin continuava a servir a
     * versão antiga. O editor só é usado por quem tem sessão iniciada: os ficheiros passam
     * por admin-ajax.php, que esses caches não guardam para utilizadores autenticados.
     * Para desligar: add_filter('wnvc_asset_loader', '__return_false').
     */
    private static function asset_url(string $file): string {
        if (in_array($file, self::EDITOR_ASSETS, true) && apply_filters('wnvc_asset_loader', true)) {
            return add_query_arg([
                'action' => 'wnvc_asset',
                'f'      => $file,
                'v'      => self::ver($file),
            ], admin_url('admin-ajax.php'));
        }
        return WNVC_URL . 'assets/' . $file;
    }

    public static function ajax_asset(): void {
        $file = isset($_GET['f']) ? sanitize_file_name(wp_unslash((string) $_GET['f'])) : '';
        if (!in_array($file, self::EDITOR_ASSETS, true) || !self::can_use()) {
            status_header(404);
            exit;
        }
        $path = WNVC_DIR . 'assets/' . $file;
        if (!is_readable($path)) {
            status_header(404);
            exit;
        }
        $type = substr($file, -3) === '.js' ? 'application/javascript' : 'text/css';
        header('Content-Type: ' . $type . '; charset=UTF-8');
        // O endereço muda a cada versão do ficheiro (parâmetro v): o browser pode guardar,
        // proxies partilhados não (private).
        header('Cache-Control: private, max-age=31536000');
        header('X-Content-Type-Options: nosniff');
        readfile($path);
        exit;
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
        // Dados de um post (título, resumo, imagem destacada): wnvc_post[ID].
        if (preg_match('/^wnvc_post\[\d+\]$/', $id)) {
            return ['type' => 'wnvc_post', 'transport' => 'refresh', 'capability' => 'edit_posts'];
        }
        return $args;
    }

    public static function dynamic_setting_class($class, string $id, $args) {
        if (preg_match('/^wnvc_post\[\d+\]$/', $id)) {
            require_once WNVC_DIR . 'includes/class-wnvc-post-setting.php';
            return 'WNVC_Post_Setting';
        }
        return $class;
    }

    /* ---------------------------------------------------------------------
     * Identificar o post por trás de um card (classe post-ID ou link)
     * ------------------------------------------------------------------ */

    public static function ajax_resolve_post(): void {
        check_ajax_referer('wnvc', 'nonce');
        if (!self::can_use()) {
            wp_send_json_error(['message' => 'Sem permissão.'], 403);
        }

        $id = isset($_POST['id']) ? absint($_POST['id']) : 0;
        if (!$id && !empty($_POST['href'])) {
            $href = esc_url_raw(wp_unslash((string) $_POST['href']));
            $home = wp_parse_url(home_url('/'), PHP_URL_HOST);
            $host = wp_parse_url($href, PHP_URL_HOST);
            // Só links deste site.
            if ($home && $host && strcasecmp($home, $host) === 0) {
                $id = (int) url_to_postid($href);
            }
        }

        $post = $id ? get_post($id) : null;
        if (!$post || $post->post_status === 'trash' || !current_user_can('edit_post', $post->ID)) {
            wp_send_json_success(['post' => null]);
        }

        require_once WNVC_DIR . 'includes/class-wnvc-post-setting.php';
        $data  = WNVC_Post_Setting::current_data($post->ID);
        $type  = get_post_type_object($post->post_type);
        $thumb = $data['thumbnail'] ? wp_get_attachment_image_url($data['thumbnail'], 'medium') : '';

        wp_send_json_success(['post' => [
            'id'        => (int) $post->ID,
            'type'      => $type ? (string) $type->labels->singular_name : $post->post_type,
            'title'     => $data['title'],
            'excerpt'   => $data['excerpt'],
            'thumbnail' => $data['thumbnail'],
            'thumbUrl'  => $thumb ?: '',
            'supports'  => [
                'excerpt'   => post_type_supports($post->post_type, 'excerpt'),
                'thumbnail' => post_type_supports($post->post_type, 'thumbnail') && current_theme_supports('post-thumbnails'),
            ],
            'editUrl'   => (string) get_edit_post_link($post->ID, 'raw'),
        ]]);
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

        $raw   = isset($value['path']) && is_string($value['path']) ? $value['path'] : '';
        // Edições de modelo: valem em todos os singles de um tipo (ex.: @single:product).
        $tpl   = (bool) preg_match('/^@single:[a-z0-9_-]{1,20}$/', $raw);
        $path  = $tpl ? $raw : ($raw !== '' ? self::normalize_path($raw) : '');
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
            $item = ['s' => $s, 'html' => self::sanitize_html($html)];
            // Assinatura do elemento original: no modelo, só se aplica onde o elemento é igual.
            if (isset($edit['h']) && is_string($edit['h']) && preg_match('/^[a-z0-9]{1,13}$/', $edit['h'])) {
                $item['h'] = $edit['h'];
            } elseif ($tpl) {
                continue;
            }
            $clean[] = $item;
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

    /** Tipo do single atual (ex.: 'product'), ou '' fora de um single. */
    public static function single_type(): string {
        if (!is_singular() || is_front_page()) {
            return '';
        }
        $type = (string) get_post_type();
        return preg_match('/^[a-z0-9_-]{1,20}$/', $type) ? $type : '';
    }

    private static function entry_edits(array $all, string $path): array {
        foreach ($all as $entry) {
            if (is_array($entry) && isset($entry['path']) && $entry['path'] === $path && !empty($entry['edits'])) {
                return array_values($entry['edits']);
            }
        }
        return [];
    }

    /** Edições desta página: primeiro as do modelo do tipo (se for um single), depois as da página. */
    private static function edits_for_path(string $path): array {
        // Na pré-visualização, get_option devolve já os valores do rascunho.
        $all = get_option(self::OPTION, []);
        if (!is_array($all)) {
            return [];
        }
        $type = self::single_type();
        $tpl  = $type !== '' ? self::entry_edits($all, '@single:' . $type) : [];
        return array_merge($tpl, self::entry_edits($all, $path));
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
        wp_enqueue_style('wnvc-controls', self::asset_url('controls.css'), [], self::ver('controls.css'));
        wp_enqueue_script('wnvc-controls', self::asset_url('controls.js'), ['customize-controls'], self::ver('controls.js'), true);
        wp_localize_script('wnvc-controls', 'WNVC', [
            'canCss'     => current_user_can('edit_css'),
            'cssSetting' => 'custom_css[' . get_stylesheet() . ']',
            'ajaxUrl'    => admin_url('admin-ajax.php'),
            'nonce'      => wp_create_nonce('wnvc'),
            'canTemplate' => current_user_can('edit_others_posts'),
        ]);
    }

    public static function enqueue_preview(): void {
        if (!self::can_use()) {
            return;
        }

        add_action('wp_enqueue_scripts', static function (): void {
            wp_enqueue_style('wnvc-preview', self::asset_url('preview.css'), [], self::ver('preview.css'));
            wp_enqueue_script('wnvc-preview', self::asset_url('preview.js'), ['customize-preview'], self::ver('preview.js'), true);
            $type = self::single_type();
            $obj  = $type ? get_post_type_object($type) : null;
            wp_add_inline_script('wnvc-preview', 'window.WNVC_CTX=' . wp_json_encode([
                'single' => $type ?: null,
                'label'  => $obj ? (string) $obj->labels->singular_name : '',
                'title'  => $type ? wp_strip_all_tags((string) get_the_title(get_queried_object_id())) : '',
            ]) . ';', 'before');
        });
    }
}

WNVC_Plugin::init();
