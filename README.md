# Live Editor no Personalizar

Transforma o Personalizar clássico do WordPress (Aparência › Personalizar) num editor visual: seleciona-se um elemento na pré-visualização e edita-se num painel de propriedades à direita. Não altera a interface do wp-admin; só carrega dentro do Personalizar, para utilizadores com `customize` e `edit_theme_options`.

## Como usar

1. Abra Aparência › Personalizar e clique no **lápis** no canto inferior direito da pré-visualização.
2. Clique num elemento da pré-visualização. Com o editor ativo, os links não navegam; `Esc` limpa a seleção.
3. Edite no painel à direita. As alterações aparecem na hora e ficam **em rascunho** até carregar em **Publicar** (pode também guardar rascunho ou agendar, como em qualquer opção do Personalizar).

## Painel de propriedades

- **Caminho** do elemento: clique num nível para selecionar o pai.
- **Conteúdo**: texto (com HTML inline), link e "abrir num novo separador", imagem (URL ou Biblioteca de Média) e texto alternativo, classes e ID.
- **Style**: layout (display, flex, gap), espaçamento, tamanho, tipografia, cor, fundo, borda, sombra e opacidade. O campo mostra como referência o valor atual calculado.
  - **Aplicar a uma classe ou ID**: grava no **CSS adicional** do tema, dentro de um bloco gerido (`/* wnvc:start … */ … /* wnvc:end */`). O CSS manual fora do bloco fica intacto. As regras levam `:root` à frente para vencer o CSS do tema.
  - **Só este elemento**: grava no atributo `style` do elemento, nesta página.
  - Sem a permissão `edit_css`, só está disponível "Só este elemento".
- **HTML**: edição direta do elemento (tem de ser um único elemento).
- **Repor original** retira a edição do elemento e recarrega a pré-visualização.

## Como é guardado

- Cada página tem uma configuração do Personalizar `wnvc_edits[chave]` (opção `wnvc_edits`), com o caminho da página e a lista de edições (`seletor`, `html`). Por ser uma configuração normal, entra no changeset: rascunho, pré-visualização partilhada, agendamento e Publicar.
- No site, `assets/runtime.js` aplica as edições publicadas da página atual para todos os visitantes. Na pré-visualização, o WordPress já entrega os valores do rascunho, por isso as edições continuam visíveis quando a pré-visualização recarrega.
- O HTML é limpo no servidor: `wp_kses_post` para quem não tem `unfiltered_html`; para os restantes, scripts e atributos de evento são removidos.

## Arquitetura

- `assets/controls.js` / `controls.css`: janela do Personalizar (botão, painel, formulários, gravação nas configurações).
- `assets/preview.js` / `preview.css`: dentro do iframe da pré-visualização (contornos, seleção, aplicar alterações ao vivo).
- `assets/runtime.js`: aplica as edições guardadas no site.
- Comunicação por `wp.customize.previewer` ↔ `wp.customize.preview` (mensagens `wnvc-*`).
- Elementos identificados por caminho `body > tag:nth-of-type(n) > …`. Se o tema mudar a estrutura da página, uma edição pode deixar de encontrar o seu elemento; nesse caso é ignorada.

## Histórico

- **0.7.0**: estilos por dispositivo no separador Style (Computador, Tablet até 1024 px, Telemóvel até 767 px), ligados aos botões de dispositivo do Personalizar; o bloco gerido do CSS adicional passa a ter `@media` para Tablet e Telemóvel.
- **0.6.0**: num single, "Aplicar a: Todos os singles de <Tipo>" grava a edição como modelo do tipo (`@single:<tipo>`); só se aplica nos singles onde o elemento original é igual (tag e texto); blocos com o título ou a imagem destacada do post ficam só nesta página; requer `edit_others_posts`.
- **0.5.0**: separador **Camadas** com a árvore da página (nomes legíveis, classe e excerto de texto), aberto também pelo botão de camadas acima do lápis; passar o rato destaca o elemento na pré-visualização, clicar seleciona-o.
- **0.4.1**: os ficheiros do editor passam a ser servidos por admin-ajax.php (só para quem tem sessão iniciada), porque caches de servidor como o nginx do cPanel ignoravam o ?ver= e continuavam a servir versões antigas. Desligar com o filtro `wnvc_asset_loader`.
- **0.4.0**: cards de posts e CPT reconhecidos (classe post-ID ou link do card); secção "Post" no painel para editar título, resumo e imagem destacada do próprio post, em rascunho até Publicar (configuração `wnvc_post[ID]`).
- **0.3.0**: cards e blocos (ex.: itens de CPT) mostram todos os campos editáveis de uma vez: textos, imagens, imagens de fundo e links; camadas decorativas por cima dos cards são ignoradas na seleção; textos editados sem ver HTML (negrito e itálico).
- **0.2.2**: painel só abre com um elemento selecionado; ficheiros carregados com a data de alteração para o cache não servir versões antigas.
- **0.2.1**: corrige a seleção de elementos no WordPress real (o script da pré-visualização terminava antes de o Personalizar arrancar); arranque também com scripts adiados por plugins de cache; botão passa a lápis flutuante à direita; aviso quando a pré-visualização não responde.
- **0.2.0**: edições gravadas no changeset do Personalizar (rascunho → Publicar) e aplicadas no site; separador Style a escrever no CSS adicional ou no próprio elemento.
- **0.1.0**: seleção na pré-visualização e painel de propriedades (Conteúdo e HTML), sem gravação.

## Próxima fase

A fase 3 (camadas, singles e breakpoints) está concluída. Ideias seguintes: breakpoints personalizáveis, desfazer/refazer no painel e testar num WordPress real com vários temas.
