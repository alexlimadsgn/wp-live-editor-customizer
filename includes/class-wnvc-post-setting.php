<?php
/**
 * Configuração do Personalizar para os dados de um post: wnvc_post[ID].
 *
 * Valor: [ 'title' => string, 'excerpt' => string, 'thumbnail' => int ].
 * Na pré-visualização filtra título, resumo e imagem destacada desse post;
 * ao Publicar (ou na data agendada) grava-os no próprio post.
 */

if (!defined('ABSPATH')) {
    exit;
}

class WNVC_Post_Setting extends WP_Customize_Setting {

    public $type = 'wnvc_post';

    public $transport = 'refresh';

    /** @var int */
    public $post_id = 0;

    public function __construct($manager, $id, $args = []) {
        parent::__construct($manager, $id, $args);
        if (preg_match('/^wnvc_post\[(\d+)\]$/', $this->id, $m)) {
            $this->post_id = (int) $m[1];
        }
    }

    /** Só quem pode editar este post concreto. */
    public function check_capabilities() {
        return $this->post_id > 0 && get_post($this->post_id) && current_user_can('edit_post', $this->post_id);
    }

    public static function current_data(int $post_id): array {
        $post = get_post($post_id);
        if (!$post) {
            return [];
        }
        return [
            'title'     => (string) $post->post_title,
            'excerpt'   => (string) $post->post_excerpt,
            'thumbnail' => (int) get_post_thumbnail_id($post),
        ];
    }

    public function value() {
        $value = $this->post_value(null);
        return is_array($value) ? $value : self::current_data($this->post_id);
    }

    public function sanitize($value) {
        if (is_string($value)) {
            $value = json_decode($value, true);
        }
        if (!is_array($value)) {
            return null;
        }

        $out = [];
        if (isset($value['title']) && is_scalar($value['title'])) {
            // Títulos aceitam só formatação inline simples.
            $out['title'] = trim(wp_kses((string) $value['title'], [
                'strong' => [], 'b' => [], 'em' => [], 'i' => [], 'br' => [], 'span' => ['class' => true],
            ]));
        }
        if (isset($value['excerpt']) && is_scalar($value['excerpt'])) {
            $out['excerpt'] = sanitize_textarea_field((string) $value['excerpt']);
        }
        if (array_key_exists('thumbnail', $value)) {
            $tid = absint($value['thumbnail']);
            if ($tid === 0 || wp_attachment_is_image($tid)) {
                $out['thumbnail'] = $tid;
            }
        }
        return $out;
    }

    public function preview() {
        if ($this->is_previewed) {
            return true;
        }
        $value = $this->post_value(null);
        if (!is_array($value) || !$this->post_id) {
            return false;
        }
        $this->is_previewed = true;
        $id = $this->post_id;

        if (isset($value['title'])) {
            $title = $value['title'];
            add_filter('the_title', static function ($t, $pid = 0) use ($id, $title) {
                return (int) $pid === $id ? $title : $t;
            }, 20, 2);
            add_filter('single_post_title', static function ($t, $post = null) use ($id, $title) {
                return ($post && (int) $post->ID === $id) ? wp_strip_all_tags($title) : $t;
            }, 20, 2);
        }

        if (isset($value['excerpt'])) {
            $excerpt = $value['excerpt'];
            add_filter('get_the_excerpt', static function ($e, $post = null) use ($id, $excerpt) {
                return ($post && (int) $post->ID === $id) ? $excerpt : $e;
            }, 20, 2);
        }

        if (array_key_exists('thumbnail', $value)) {
            $tid = (int) $value['thumbnail'];
            // Temas que leem a meta diretamente e get_post_thumbnail_id() (que lê a meta).
            add_filter('get_post_metadata', static function ($check, $object_id, $key) use ($id, $tid) {
                if ((int) $object_id === $id && $key === '_thumbnail_id') {
                    return [$tid ? (string) $tid : ''];
                }
                return $check;
            }, 20, 3);
        }

        return true;
    }

    protected function update($value) {
        if (!is_array($value) || !$this->post_id || !get_post($this->post_id)) {
            return false;
        }

        $args = ['ID' => $this->post_id];
        if (isset($value['title'])) {
            $args['post_title'] = $value['title'];
        }
        if (isset($value['excerpt'])) {
            $args['post_excerpt'] = $value['excerpt'];
        }
        if (count($args) > 1) {
            $res = wp_update_post(wp_slash($args), true);
            if (is_wp_error($res)) {
                return false;
            }
        }

        if (array_key_exists('thumbnail', $value)) {
            if ((int) $value['thumbnail'] > 0) {
                set_post_thumbnail($this->post_id, (int) $value['thumbnail']);
            } else {
                delete_post_thumbnail($this->post_id);
            }
        }

        return true;
    }
}
