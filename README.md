# Loja Online

As categorias de anúncios incluem Imóveis, Autos e Moto, Eletrônicos e Celulares, Móveis e Casa, Eletrodomésticos, Farmácia, Comida, Serviços Locais, Moda e Calçados e Variedades. As categorias Farmácia e Comida estão disponíveis na navegação e no formulário de publicação.

## Aplicativo Android (APK)

O projeto Android fica em `android-app/` e contém dois apps independentes: Loja Online abre `https://joaoyutyu.github.io/LOJAS-ONLINE/`, enquanto Loja Online Admin abre `https://joaoyutyu.github.io/LOJAS-ONLINE/admin.html`. Os dois usam a logo do site, têm IDs próprios, podem ser instalados juntos e precisam de internet. As barras superior e inferior do Android acompanham o tema claro/escuro da página. Links externos são abertos no navegador do aparelho; no app público, o seletor de fotos do Android é usado para enviar imagens.

Para gerar os APKs assinados de distribuição, use `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-apk.ps1` dentro de `android-app/`; acrescente `-Module admin` para gerar o aplicativo administrativo. Os arquivos finais ficam em `android-app/dist/clima-bom-compra-e-venda.apk` e `android-app/dist/clima-bom-compra-e-venda-admin.apk`. O script cria uma chave de distribuição na primeira execução e guarda a chave e a senha protegida pelo Windows fora do projeto. Preserve esses arquivos: são necessários para assinar futuras atualizações que possam ser instaladas sobre os APKs atuais. Builds feitos diretamente pelo Android Studio não usam essa chave automaticamente.

Os identificadores são `com.joaoyutyu.climabom` para o app público e `com.joaoyutyu.climabom.admin` para o administrativo; mantenha cada ID estável para permitir atualizações. Os APKs de depuração podem ser instalados diretamente, mas a distribuição final requer assinatura própria.

## Configuração do Supabase

O site e o painel estão configurados para o projeto Supabase selecionado (`CLIMA_BOM_LOCAL_DEMO = false` em `index.html` e `admin.html`). Antes de usar, execute `supabase_setup.sql` no projeto escolhido e implante as Edge Functions necessárias. Para voltar ao modo de teste local, defina `CLIMA_BOM_LOCAL_DEMO = true` nos dois arquivos; nesse modo, contas, sessão, lojas, anúncios e fotos ficam apenas no navegador e não são sincronizados entre navegadores ou dispositivos.

A vitrine pública fica em `/` (ou `/?loja=slug`) e permite navegar sem login; nela, as opções de entrar e anunciar ficam ocultas. O dono acessa `/?acesso=dono`, que abre a tela de login e habilita a gestão dos anúncios. Esse acesso não mostra favoritos nem chamadas públicas de anúncio; depois de entrar, o botão “Adicionar anúncio” fica no perfil. Na conta do dono, os links público da loja e de acesso do dono podem ser copiados.

No Supabase, configure o Site URL de Authentication como `https://joaoyutyu.github.io/LOJAS-ONLINE/` e permita redirects nesse endereço (por exemplo, `https://joaoyutyu.github.io/LOJAS-ONLINE/**`).

Execute o arquivo `supabase_setup.sql` no SQL Editor do projeto Supabase para configurar os anúncios, fotos, perfis públicos e planos de conta. O limite de cada conta é configurado pelo administrador como 50, 150 ou ilimitado; as contas existentes e novas começam com limite de 50. Reduzir o limite não exclui anúncios já cadastrados.

Em um projeto existente, aplique `supabase/migrations/20270101003743_configurable_account_ad_limits.sql` e implante novamente `publish-ad` e `admin-dashboard` para ativar o limite configurável.

Para habilitar as lojas isoladas por URL, aplique `supabase/migrations/20261231193000_store_isolation_and_blocking.sql` antes de implantar o painel atualizado. Para adicionar o tipo de vitrine Loja/Farmácia a um projeto existente, aplique também `supabase/migrations/20261231210500_store_account_type.sql` e implante novamente `admin-dashboard`. O `supabase_setup.sql` contém ambas as estruturas para instalações novas. Lojas do tipo Farmácia abrem `temas/farmacia/farmanobre_farm_cia_loja_online.html` pelo link público `?loja=slug`, carregam o nome e os anúncios aprovados da conta, e mantêm o isolamento por loja. Lojas do tipo Loja continuam na vitrine geral e mostram todas as categorias. Os dois tipos usam o mesmo login e perfil do dono por `index.html?acesso=dono`; a página de Farmácia oferece acesso direto a esse fluxo.

Implante a função de exclusão de conta com `supabase functions deploy delete-account`. Ela exige uma sessão autenticada e remove anúncios, fotos, perfil, registros de moderação, todos os objetos do Storage pertencentes à conta e a conta de autenticação (incluindo o e-mail ativo).

Implante `publish-ad` para publicar anúncios imediatamente, sem verificação automática prévia. Implante `admin-dashboard` e `admin-approve-ad` para habilitar o painel administrativo; `delete-account` e `report-ad` habilitam exclusão de conta e denúncias. A Loja Parceira continua controlando os benefícios de destaque e turbinadas; ela não altera o limite de anúncios definido para cada conta. Ao desativar a parceria, anúncios existentes permanecem cadastrados, enquanto destaques e turbinadas ativas são encerrados.

Contas Loja Parceira podem turbinar até 2 anúncios por mês, com duração escolhida de 1, 2 ou 3 dias. A contagem mensal e a expiração são validadas no banco Supabase; somente anúncios aprovados podem ser turbinados. Execute primeiro o `supabase_setup.sql` atualizado para criar as tabelas, políticas e funções necessárias.

## Painel administrativo

O painel fica em `/admin.html` e não aparece na navegação pública. A página usa a autenticação Supabase, mas a autorização é conferida novamente no servidor; não coloque senha nem chave `service_role` no HTML. Suspender uma conta também bloqueia sua loja e oculta os anúncios da leitura pública; reativar a conta desbloqueia a loja.

Configure no projeto Supabase o segredo `ADMIN_EMAIL` com o e-mail confirmado da conta administradora e implante a função protegida:

```sh
supabase secrets set ADMIN_EMAIL=seu-email-admin@exemplo.com
supabase functions deploy admin-dashboard
```

O serviço `SUPABASE_SERVICE_ROLE_KEY` é fornecido pelo ambiente das Edge Functions do Supabase. O painel mostra contagens de usuários e anúncios, anúncios pendentes, permite abrir um usuário para ver os anúncios agrupados por categoria, destacar individualmente anúncios aprovados, suspender/reativar ou excluir contas, enviar um link de redefinição de senha e consultar métricas do servidor. Em celulares e tablets, a navegação por ícones troca entre telas separadas de resumo, recursos, usuários, moderação, denúncias e banner; a busca por nome ou e-mail fica dentro da tela Usuários. O botão Voltar retorna à seção anterior e recolhe os anúncios do usuário aberto antes de sair da lista. Os anúncios usam cards compactos com imagem, categoria, preço, status e destaque. As ações de conta disponíveis são suspender/reativar e excluir. Ao excluir um anúncio, o painel também remove as denúncias vinculadas a ele. O botão de tema claro/escuro salva a preferência, e as barras de rolagem ficam ocultas sem desativar a rolagem. A exclusão remove anúncios, fotos, perfil, registros de moderação, arquivos de Storage pertencentes ao usuário e a conta de autenticação com o e-mail ativo. A própria conta administradora não pode ser suspensa nem excluída pelo painel.

Para habilitar o histórico, aplique `supabase/migrations/20261231120000_admin_marketplace_analytics.sql` no projeto antes de implantar a Edge Function atualizada. O SQL completo também está espelhado em `supabase_setup.sql`; não é necessário reaplicar todo o setup em um projeto existente. As tabelas novas têm RLS e só são consultadas pelo backend administrativo. A migração não modifica nem apaga dados ou colunas existentes; adiciona apenas um trigger de inserção em `storage.objects` para contar uploads de imagens.

As páginas continuam registrando sessões conectadas pelo Supabase Realtime Presence; isso conta conexões, não pessoas. Visitas e visualizações por dia são registradas automaticamente usando um UUID aleatório local, deduplicação diária e retenção de eventos individuais por até 90 dias. Usuários e anúncios históricos usam suas datas reais de criação; uploads diários, eventos de visita e snapshots começam na implantação, sem backfill fictício. Os snapshots de CPU, memória, banco e Storage guardam no máximo uma amostra por hora enquanto o painel administrativo está ativo; períodos sem amostras ficam visíveis como lacunas.

O painel mostra tamanho real do banco, Storage, contagem de imagens, conexões, uso de CPU/RAM/disco quando a API fornece esses valores e barras de referência das cotas publicadas para o plano Free. CPU, RAM e disco do servidor são utilização observada, não limites de cobrança. A API de métricas conectada não fornece egress faturável com/sem cache, consumo de banda de imagens nem MAU faturável; esses dados são marcados como indisponíveis, sem estimativas apresentadas como medições. As cotas de plano são referências públicas e devem ser revistas se o plano ou os limites do Supabase mudarem.

Os planos Loja Grátis e Loja Parceira são apresentados quando o anunciante atinge o limite grátis; a tela abre com a Loja Parceira selecionada, e a mudança só vale após confirmação manual. Em computadores, as telas internas de anúncio, publicação, conta, favoritos e perfil são centralizadas e limitadas à largura da página inicial; em celulares, continuam ocupando a tela inteira. O X e o botão Voltar retornam à tela anterior pelo histórico do navegador; ao editar um anúncio, voltar retorna a “Meus anúncios”, e ao abrir um anúncio pelos favoritos, retorna à lista de favoritos. A alteração do nome, da foto e do banner fica agrupada na opção recolhida “Editar perfil”; os seletores indicam tamanhos recomendados de 400 x 400 px para foto de perfil, 1200 x 400 px para banner e 1200 x 1200 px para fotos de anúncios. A aba “Meus anúncios” agrupa as publicações por categoria e reorganiza os cards para celulares e tablets.

Anúncios da categoria “Serviços Locais” sempre exibem “A combinar”; o formulário não solicita preço e salva o valor como zero. Perfis sem foto exibem o leão como avatar padrão; a foto e o banner podem ser escolhidos da galeria. O perfil público mostra o nome abaixo da foto do anunciante sobre um banner responsivo, com um fundo padrão quando ainda não há banner.