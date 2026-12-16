# Calculos HE

Script do Tampermonkey que calcula horas extras na página de consulta do ponto.

Desenvolvido por Arcenal e RBA.

## Instalar

1. Instale a extensão **Tampermonkey** no navegador.
2. Abra o link abaixo. O Tampermonkey mostra a tela de instalação; clique em **Instalar**.

   **https://raw.githubusercontent.com/abrivoire/calculos-he/release/calculos-he.user.js**

Se você já tinha o script colado à mão, apague o antigo no painel do Tampermonkey e instale por esse link. Só assim ele recebe as atualizações.

## Atualizações

O Tampermonkey procura versões novas sozinho, de tempos em tempos. Para buscar na hora: ícone do Tampermonkey → **Procurar atualizações de userscripts**.

## Como funciona o repositório (para quem mantém)

- `main`: desenvolvimento. Pode receber commits à vontade; ninguém recebe nada daqui.
- `release`: o que os colegas recebem. O link de instalação aponta para este ramo.

Para publicar uma versão:

1. Suba o `@version` no cabeçalho de `calculos-he.user.js` (ex.: 2.3 → 2.4) e acrescente as notas abaixo e em `NOTAS_VERSAO`, no script.
2. Faça commit no `main`.
3. Leve o `main` para o `release`:

   ```bash
   git checkout release
   git merge --ff-only main
   git push origin release
   git checkout main
   ```

O Tampermonkey só atualiza quando o `@version` sobe. Não mude o `@name` nem o `@namespace`, senão ele instala um script novo ao lado do antigo.

## Notas da versão

### v2.5

- Botão "Esconder" no rodapé: some com a calculadora da página (e "Mostrar calculadora" para voltar). A escolha fica guardada.
- Campo "Intervalo": planeje um almoço maior ou menor (minutos ou h:mm). Fica guardado; depois de batido, mostra o real.
- Aviso quando o intervalo planejado fica abaixo de 1h numa jornada de mais de 6h.
- Limpar também volta o intervalo para 1:06.

### v2.4

- Primeira versão distribuída pela atualização automática (teste do canal de atualização). Sem mudanças de funcionamento.

### v2.3

- Extra sobre 8h24: botões +0:30, +1:00, +1:36 e campo livre em minutos (ex.: 36, ou -30).
- "Sair às": informe a hora de saída e veja quanto de extra (ou negativo) dá.
- Meta, Extra e Sair às andam juntos: mudar um atualiza os outros dois. Um único Calcular (ou Enter em qualquer campo).
- Negativo no banco quando a meta fica abaixo de 8h24 (ex.: 04:00, 06:00).
- Extra do dia ao lado do "Trabalhado", com aviso quando passa do limite.
- Aviso quando a meta passa do limite do dia (10h ou 6h seguidas após o almoço).
- Botão Limpar: volta para 8h24.
- Layout novo em 2 linhas; controles descem para baixo do texto em telas estreitas.
- Atualização automática pelo Tampermonkey (este repositório).
