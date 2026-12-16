// ==UserScript==
// @name         Calculos HE v2.0
// @namespace    http://tampermonkey.net/
// @version      2.5
// @author       Arcenal e RBA
// @description  Calculadora de horas extras com suporte a N marcações, identificacao automatica de almoco vs saidas intermediarias
// @match        *://*/core/Ponto/Consulta*
// @grant        none
// @noframes
// @updateURL    https://raw.githubusercontent.com/abrivoire/calculos-he/release/calculos-he.user.js
// @downloadURL  https://raw.githubusercontent.com/abrivoire/calculos-he/release/calculos-he.user.js
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '2.5';

    // ─── Notas da versao (aparecem ao passar o mouse sobre a versao no rodape) ───
    const NOTAS_VERSAO = [
        'v2.5',
        '• Botão "Esconder" no rodapé: some com a calculadora da página (e "Mostrar calculadora" para voltar). A escolha fica guardada.',
        '• Campo "Intervalo": planeje um almoço maior ou menor (minutos ou h:mm). Fica guardado; depois de batido, mostra o real.',
        '• Aviso quando o intervalo planejado fica abaixo de 1h numa jornada de mais de 6h.',
        '• Limpar também volta o intervalo para 1:06.',
        '',
        'v2.4',
        '• Primeira versão distribuída pela atualização automática (teste do canal de atualização).',
        '',
        'v2.3',
        '• Extra sobre 8h24: botões +0:30, +1:00, +1:36 e campo livre em minutos (ex.: 36, ou -30).',
        '• "Sair às": informe a hora de saída e veja quanto de extra (ou negativo) dá.',
        '• Meta, Extra e Sair às andam juntos: mudar um atualiza os outros dois. Um único Calcular (ou Enter em qualquer campo).',
        '• Negativo no banco quando a meta fica abaixo de 8h24 (ex.: 04:00, 06:00).',
        '• Extra do dia ao lado do "Trabalhado", com aviso quando passa do limite.',
        '• Aviso quando a meta passa do limite do dia (10h ou 6h seguidas após o almoço).',
        '• Botão Limpar: volta para 8h24.',
        '• Layout novo em 2 linhas; controles descem para baixo do texto em telas estreitas.',
        '• Atualização automática pelo Tampermonkey (github.com/abrivoire/calculos-he).'
    ].join('\n');

    const JORNADA_REGULAR = 8 * 60 + 24; // 8h24m
    const MAX_EXTRA_DIARIO = 96; // 1h36m (limite de HE por dia)
    const INTERVALO_FIXO = 66; // 1h06m (intervalo de almoco padrao)

    // ─── Preferencias guardadas no navegador (localStorage) ───
    const lerPref = (chave, padrao) => {
        try {
            const v = localStorage.getItem(`calculosHE.${chave}`);
            return v === null ? padrao : JSON.parse(v);
        } catch (e) { return padrao; }
    };
    const gravarPref = (chave, valor) => {
        try { localStorage.setItem(`calculosHE.${chave}`, JSON.stringify(valor)); } catch (e) { /* sem armazenamento */ }
    };

    // NOVO v2.5: intervalo planejado para quando o almoco ainda nao foi batido (padrao 1h06)
    let intervaloPlanejado = lerPref('intervalo', INTERVALO_FIXO);
    // Meta em uso, mantida quando o quadro e redesenhado (ex.: ao mudar o intervalo)
    let metaPersistida = null;
    // Ultimo saldo lido, para nao buscar de novo a cada redesenho
    let saldoCache = null;

    // NOVO v2.5: esconder/mostrar a calculadora. Uma classe no <html> esconde o quadro
    // e os resultados por linha; o rodape (com o botao "Mostrar") continua visivel.
    const estaOculto = () => document.documentElement.classList.contains('he-oculto');
    const definirOculto = (oculto) => {
        document.documentElement.classList.toggle('he-oculto', oculto);
        gravarPref('oculto', oculto);
    };
    const aplicarEstiloOculto = () => {
        if (!document.getElementById('he-estilo-oculto')) {
            const estilo = document.createElement('style');
            estilo.id = 'he-estilo-oculto';
            estilo.textContent = '.he-oculto .he-projecoes-box, .he-oculto .he-resultado { display: none !important; }';
            document.head.appendChild(estilo);
        }
        document.documentElement.classList.toggle('he-oculto', !!lerPref('oculto', false));
    };
    const HE_SABADO_LIMITE = 6 * 60; // 6h
    const MIN_ALMOCO = 30; // gaps menores que isso sao "saidas intermediarias", nunca almoco

    // Mesmo dominio da pagina do ponto (sem endereco fixo no codigo)
    const BH_URL = `${location.origin}/core/BancoDeHoras/Consulta`;

    // ─── Utilitarios ───
    const ehHora = (txt) => /^\d{2}:\d{2}$/.test(txt);

    const formatarMinutos = (minutos) => {
        const h = Math.floor(Math.abs(minutos) / 60);
        const m = Math.abs(minutos) % 60;
        return `${minutos < 0 ? '-' : ''}${h}h${m.toString().padStart(2, '0')}m`;
    };

    const paraMinutos = (horario) => {
        const [h, m] = horario.split(':').map(Number);
        return h * 60 + m;
    };

    const formatarHora = (totalMin) => {
        const minutosNoDia = ((totalMin % 1440) + 1440) % 1440;
        const h = Math.floor(minutosNoDia / 60);
        const m = minutosNoDia % 60;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };

    const agoraEmMinutos = () => {
        const d = new Date();
        return d.getHours() * 60 + d.getMinutes();
    };

    const obterTabelaRegistros = () => document.querySelector('#tbl_registros');

    const obterContainerRegistros = () => {
        const tabela = obterTabelaRegistros();
        if (!tabela) return null;
        return tabela.closest('.table-responsive') || tabela.parentElement;
    };

    const obterTdMarcacoes = (linha) => linha.querySelector('td[label="Marcações"], td:nth-child(3)');

    // So aceita textos no formato hh:mm (ignora rotulos, icones, etc.)
    const obterHorarios = (tdMarcacoes) =>
        Array.from(tdMarcacoes.querySelectorAll('span'))
            .map(span => span.textContent.trim())
            .filter(ehHora);

    // Le a data da 1a coluna ("dd/mm/aaaa - ...")
    const obterDataLinha = (linha) => {
        const td = linha.querySelector('td:nth-child(1)');
        if (!td) return null;
        const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(td.textContent);
        if (!m) return null;
        return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    };

    const ehHoje = (data) => {
        if (!data) return false;
        const h = new Date();
        return data.getFullYear() === h.getFullYear() && data.getMonth() === h.getMonth() && data.getDate() === h.getDate();
    };

    // ─── Soma dos periodos trabalhados (pares fechados E→S) ───
    const calcularTotalMinutos = (horarios) => {
        let total = 0;
        for (let i = 0; i + 1 < horarios.length; i += 2) {
            total += paraMinutos(horarios[i + 1]) - paraMinutos(horarios[i]);
        }
        return total;
    };

    // ─── Gaps fechados (saida → retorno) ───
    const extrairGaps = (horarios) => {
        const gaps = [];
        for (let i = 1; i + 1 < horarios.length; i += 2) {
            gaps.push({
                saidaIdx: i,
                retornoIdx: i + 1,
                duracao: paraMinutos(horarios[i + 1]) - paraMinutos(horarios[i]),
                horaSaida: paraMinutos(horarios[i]),
                horarioSaida: horarios[i],
                horarioRetorno: horarios[i + 1]
            });
        }
        return gaps;
    };

    // ─── Identifica qual gap fechado eh o almoco ───
    // CORRECAO v2.0: funciona a partir de 3 marcacoes (E, S, E) — ou seja, logo
    // apos voltar do almoco. Antes exigia 4 e o intervalo real era ignorado.
    const identificarAlmoco = (horarios) => {
        if (horarios.length < 3) return null;

        const candidatos = extrairGaps(horarios).filter(g => g.duracao >= MIN_ALMOCO);
        if (candidatos.length === 0) return null;
        if (candidatos.length === 1) return candidatos[0];

        const inicioDia = paraMinutos(horarios[0]);
        const fimDia = paraMinutos(horarios[horarios.length - 1]);
        const totalPresenca = fimDia - inicioDia;

        const scored = candidatos.map(gap => {
            let score = 0;

            // 1: duracao proxima do intervalo fixo (1h06)
            const diffFixo = Math.abs(gap.duracao - INTERVALO_FIXO);
            if (diffFixo <= 5) score += 35;
            else if (diffFixo <= 15) score += 25;
            else if (diffFixo <= 30) score += 15;
            else if (gap.duracao >= 45 && gap.duracao <= 150) score += 5;

            // 2: horario tipico de almoco
            if (gap.horaSaida >= 11 * 60 + 30 && gap.horaSaida <= 14 * 60) score += 25;
            else if (gap.horaSaida >= 11 * 60 && gap.horaSaida < 11 * 60 + 30) score += 18;
            else if (gap.horaSaida >= 10 * 60 + 30 && gap.horaSaida < 11 * 60) score += 8;
            else if (gap.horaSaida > 14 * 60 && gap.horaSaida <= 15 * 60 + 30) score += 12;

            // 3: divide a jornada de forma equilibrada
            if (totalPresenca > 0) {
                const diffMeio = Math.abs((gap.horaSaida - inicioDia) / totalPresenca - 0.48);
                if (diffMeio <= 0.08) score += 25;
                else if (diffMeio <= 0.15) score += 18;
                else if (diffMeio <= 0.25) score += 10;
            }

            // 4: penaliza gaps muito longos
            if (gap.duracao > 180) score -= 15;

            return { ...gap, score };
        });

        scored.sort((a, b) => b.score - a.score);
        return scored[0];
    };

    // ─── Resumo visual dos periodos (so quando ha mais de um gap) ───
    const construirResumoPeriodos = (horarios, almocoGap) => {
        if (horarios.length <= 4) return '';

        const partes = [];
        for (let i = 0; i + 1 < horarios.length; i += 2) {
            const dur = paraMinutos(horarios[i + 1]) - paraMinutos(horarios[i]);
            partes.push(`<span style="color:#1a5276;">P${(i / 2) + 1}: ${formatarMinutos(dur)}</span>`);
        }

        if (almocoGap) {
            partes.push(`<span style="color:#1e8e3e;">🍽 Alm: ${almocoGap.horarioSaida}→${almocoGap.horarioRetorno} (${formatarMinutos(almocoGap.duracao)})</span>`);
        }

        extrairGaps(horarios)
            .filter(g => !almocoGap || g.saidaIdx !== almocoGap.saidaIdx)
            .forEach(g => {
                partes.push(`<span style="color:#e67e22;">⚠️ Saída: ${g.horarioSaida}→${g.horarioRetorno} (${formatarMinutos(g.duracao)})</span>`);
            });

        return `<div style="font-size:11px;margin-top:3px;line-height:1.5;">${partes.join(' | ')}</div>`;
    };

    // ════════════════════════════════════════════════════════════
    //  Calculo de HE por linha da tabela
    // ════════════════════════════════════════════════════════════
    const calcularHoras = () => {
        const tabela = obterTabelaRegistros();
        if (!tabela) return;

        let totalExtras = 0;

        tabela.querySelectorAll('tbody tr').forEach(linha => {
            const tdMarcacoes = obterTdMarcacoes(linha);
            if (!tdMarcacoes) return;

            tdMarcacoes.querySelectorAll('.he-resultado').forEach(el => el.remove());

            const horarios = obterHorarios(tdMarcacoes);
            if (horarios.length === 0) return;

            const data = obterDataLinha(linha);
            const diaSemana = data ? data.getDay() : -1;

            const divResultado = document.createElement('div');
            divResultado.className = 'he-resultado';

            if (horarios.length % 2 !== 0) {
                divResultado.innerHTML = `<strong>⚠️ Faltando marcação de ponto! (${horarios.length} marcações)</strong>`;
                divResultado.style.color = 'red';
                tdMarcacoes.appendChild(divResultado);
                return;
            }

            const almocoGap = identificarAlmoco(horarios);
            const resumoHtml = construirResumoPeriodos(horarios, almocoGap);
            const totalMinutos = calcularTotalMinutos(horarios);

            if (diaSemana === 6) { // Sabado
                const extra = Math.min(totalMinutos, HE_SABADO_LIMITE);
                totalExtras += extra;
                divResultado.innerHTML = `<strong>HE Sábado:</strong> ${formatarMinutos(extra)}${resumoHtml}`;
                divResultado.style.color = '#1e8e3e';
            } else {
                const extra = totalMinutos - JORNADA_REGULAR;
                const extraLimitado = Math.min(Math.max(extra, -JORNADA_REGULAR), MAX_EXTRA_DIARIO);
                totalExtras += extraLimitado;

                if (extraLimitado > 0) {
                    divResultado.innerHTML = `<strong>Extra:</strong> ${formatarMinutos(extraLimitado)}${resumoHtml}`;
                    divResultado.style.color = '#1e8e3e';
                } else if (extraLimitado < 0) {
                    divResultado.innerHTML = `<strong>Negativo:</strong> ${formatarMinutos(extraLimitado)}${resumoHtml}`;
                    divResultado.style.color = 'red';
                } else {
                    divResultado.innerHTML = `<strong>Na meta</strong> ${resumoHtml}`;
                    divResultado.style.color = '#2c3e50';
                }
            }

            tdMarcacoes.appendChild(divResultado);
        });

        const container = obterContainerRegistros();
        if (!container) return;

        let divTotal = container.querySelector('.he-total-extras');
        if (!divTotal) {
            divTotal = document.createElement('div');
            divTotal.className = 'he-total-extras';
            divTotal.style.textAlign = 'end';
            container.insertBefore(divTotal, container.firstChild);
        }
        divTotal.innerHTML = `<strong>Total de Horas Extras: ${formatarMinutos(totalExtras)}</strong>`;
    };

    // ════════════════════════════════════════════════════════════
    //  Projecoes do dia mais recente
    // ════════════════════════════════════════════════════════════
    const exibirProjecoesAutomaticas = () => {
        const tabela = obterTabelaRegistros();
        if (!tabela) return;

        const linhaMaisRecente = tabela.querySelector('tbody tr');
        if (!linhaMaisRecente) return;

        const tdMarcacoes = obterTdMarcacoes(linhaMaisRecente);
        if (!tdMarcacoes) return;

        const horarios = obterHorarios(tdMarcacoes);
        if (horarios.length === 0) return;

        const n = horarios.length;
        const hoje = ehHoje(obterDataLinha(linhaMaisRecente));
        const agora = agoraEmMinutos();
        const inicioMin = paraMinutos(horarios[0]);
        const ultimaMin = paraMinutos(horarios[n - 1]);

        // ─── Estado do almoco ───
        // almocoGap         → almoco ja feito (saida E retorno batidos), com duracao REAL
        // almocoEmAndamento → numero par de batidas e nenhum almoco fechado:
        //                     a ultima batida eh a saida para o almoco
        const almocoGap = identificarAlmoco(horarios);
        const almocoEmAndamento = !almocoGap && n % 2 === 0;

        const obterIntervaloPorMeta = (metaMinutos) => {
            if (metaMinutos <= 4 * 60) return 0;
            if (metaMinutos <= 6 * 60) return 15;
            return intervaloPlanejado;
        };

        // Soma de TODOS os gaps fechados (almoco real + saidas intermediarias)
        const somaGapsFechados = extrairGaps(horarios).reduce((s, g) => s + g.duracao, 0);

        // Quanto ja durou o almoco em andamento (se for hoje)
        const almocoDecorrido = (almocoEmAndamento && hoje) ? Math.max(0, agora - ultimaMin) : 0;

        // Intervalo que ainda falta "pagar" para uma dada meta
        const intervaloPendente = (metaMinutos) => {
            if (almocoGap) return 0; // ja esta em somaGapsFechados com o valor real
            const previsto = obterIntervaloPorMeta(metaMinutos);
            if (almocoEmAndamento) return Math.max(previsto, almocoDecorrido);
            return previsto;
        };

        // CORRECAO v2.0: saida = inicio + meta + todos os gaps reais + intervalo pendente
        const projetarSaida = (metaMinutos) => inicioMin + metaMinutos + somaGapsFechados + intervaloPendente(metaMinutos);

        // Intervalo usado (real ou estimado) para exibir ao usuario
        const intervaloUsado = (metaMinutos) => almocoGap ? almocoGap.duracao : intervaloPendente(metaMinutos);

        // ─── Trabalhado ate agora ───
        let jaTrabalhado = calcularTotalMinutos(horarios);
        const trabalhandoAgora = n % 2 !== 0 && hoje;
        if (trabalhandoAgora) jaTrabalhado += Math.max(0, agora - ultimaMin);

        // ─── Projecoes ───
        const projSaidaMinima = projetarSaida(JORNADA_REGULAR);

        // Limite: 10h no total, e no maximo 6h seguidas apos o almoco
        let metaLimiteFinal = JORNADA_REGULAR + MAX_EXTRA_DIARIO;
        const idxSaidaAlmoco = almocoGap ? almocoGap.saidaIdx : (almocoEmAndamento ? n - 1 : null);
        if (idxSaidaAlmoco !== null) {
            const primeiraParte = calcularTotalMinutos(horarios.slice(0, idxSaidaAlmoco + 1));
            if (primeiraParte > 0) metaLimiteFinal = Math.min(metaLimiteFinal, primeiraParte + 6 * 60);
        }
        const projSaidaLimite = projetarSaida(metaLimiteFinal);

        // ─── Saida para o intervalo ───
        let proj0;
        if (almocoGap) proj0 = almocoGap.horarioSaida;
        else if (almocoEmAndamento) proj0 = horarios[n - 1];
        else proj0 = `até ${formatarHora(inicioMin + somaGapsFechados + 6 * 60)}`; // max. 6h trabalhadas antes do almoco

        // ─── Retorno do almoco ───
        let projRetornoAlmoco;
        if (almocoGap) {
            // Intervalo REAL batido
            projRetornoAlmoco = `${almocoGap.horarioRetorno} (real ${formatarMinutos(almocoGap.duracao)})`;
        } else if (almocoEmAndamento) {
            const retornoPrevisto = ultimaMin + intervaloPlanejado;
            projRetornoAlmoco = formatarHora(retornoPrevisto);
            if (hoje) projRetornoAlmoco += ` (em intervalo há ${formatarMinutos(almocoDecorrido)})`;
        } else {
            // 6h trabalhadas + intervalo planejado (padrao 1h06)
            projRetornoAlmoco = formatarHora(inicioMin + somaGapsFechados + 6 * 60 + intervaloPlanejado);
        }

        // NOVO v2.3: le o valor do campo. Aceita duas formas:
        //   "08:24"            → meta total (como antes)
        //   "+30", "+0:40"     → minutos de EXTRA somados a jornada de 8h24
        // Devolve { meta, extra } (extra = null quando eh meta total) ou null se invalido.
        const lerEntrada = (valor) => {
            const v = valor.trim().replace(/\s+/g, '');
            const mExtra = /^\+(?:(\d{1,2}):(\d{2})|(\d{1,3})(?:m|min)?)$/i.exec(v);
            if (mExtra) {
                let extra;
                if (mExtra[3] !== undefined) {
                    extra = Number(mExtra[3]);
                } else {
                    if (Number(mExtra[2]) > 59) return null;
                    extra = Number(mExtra[1]) * 60 + Number(mExtra[2]);
                }
                return { meta: JORNADA_REGULAR + extra, extra };
            }
            const mMeta = /^(\d{1,2}):(\d{2})$/.exec(v);
            if (!mMeta || Number(mMeta[2]) > 59) return null;
            return { meta: Number(mMeta[1]) * 60 + Number(mMeta[2]), extra: null };
        };

        const avisoMarcacaoImpar = (n % 2 !== 0 && !hoje)
            ? `<div style="color:#c0392b;font-size:12px;margin-bottom:4px;">⚠️ ${n} marcações registradas — falta 1 batida</div>`
            : '';

        // Extra do dia ate agora: no sabado conta tudo (ate 6h); nos outros dias, o que passa de 8h24 (ate 1h36)
        const ehSabado = (obterDataLinha(linhaMaisRecente) || new Date()).getDay() === 6;
        const extraHojeBruto = ehSabado ? jaTrabalhado : jaTrabalhado - JORNADA_REGULAR;
        const limiteExtraHoje = ehSabado ? HE_SABADO_LIMITE : MAX_EXTRA_DIARIO;
        const extraHoje = Math.min(extraHojeBruto, limiteExtraHoje);
        const textoExtraHoje = extraHojeBruto > 0
            ? ` · Extra: <strong style="color:#1e8e3e;">+${formatarMinutos(extraHoje)}</strong>${extraHojeBruto > limiteExtraHoje ? ` <span style="color:#c0392b;">(passou ${formatarMinutos(extraHojeBruto - limiteExtraHoje)} do limite)</span>` : ''}`
            : '';
        const statusJornada = ehSabado ? '' : (jaTrabalhado >= JORNADA_REGULAR ? ' ✅' : ` (faltam ${formatarMinutos(JORNADA_REGULAR - jaTrabalhado)})`);

        const infoProgresso = (n >= 2 || trabalhandoAgora)
            ? `<span style="color:#5d6d7e;font-size:12px;font-weight:normal;white-space:nowrap;">Trabalhado: <strong>${formatarMinutos(jaTrabalhado)}</strong>${statusJornada}${textoExtraHoje}</span>`
            : '';

        const resumoHtml = construirResumoPeriodos(horarios, almocoGap);
        const resumoBox = resumoHtml ? `<div style="margin-bottom:4px;">${resumoHtml}</div>` : '';

        // ─── Box de projecoes ───
        const box = document.createElement('div');
        box.className = 'he-projecoes-box';
        Object.assign(box.style, {
            margin: '1px 0', width: '100%', boxSizing: 'border-box', padding: '8px 12px',
            background: '#f0f4f8', border: '1px solid #ccc', borderRadius: '8px',
            fontWeight: 'bold', fontSize: '15px', color: '#2c3e50', textAlign: 'left',
            // v2.3: 2 linhas, cada uma com texto a esquerda e controles a direita.
            // Cada linha usa a propria largura, entao o texto curto da linha 1 aproveita o espaco livre.
            display: 'flex', flexDirection: 'column', gap: '6px'
        });

        const SEP = ' &nbsp;&nbsp; ';
        const criarCelula = (html, estilos = {}) => {
            const d = document.createElement('div');
            d.innerHTML = html;
            Object.assign(d.style, { minWidth: '0', overflowWrap: 'anywhere' }, estilos);
            return d;
        };
        const LINHA_INTEIRA = {};

        // Avisos e resumo de varios periodos (so aparecem quando existem)
        const celulaAvisos = (avisoMarcacaoImpar || resumoBox) ? criarCelula(`${avisoMarcacaoImpar}${resumoBox}`, LINHA_INTEIRA) : null;
        // Esquerda: linha 1 intervalo e retorno | linha 2 saida e limite | linha 3 (menor) trabalhado e extra
        const esquerda1 = criarCelula(`🍽 Intervalo: ${proj0}${SEP}<span style="white-space:nowrap;">⏱️ Retorno: ${projRetornoAlmoco}</span>`);
        const esquerda2 = criarCelula(`✅ Saída: ${formatarHora(projSaidaMinima)}${SEP}🕕 Limite saída: ${formatarHora(projSaidaLimite)}`);
        const esquerda3 = infoProgresso ? criarCelula(infoProgresso) : null;

        const criarLabel = (texto) => {
            const l = document.createElement('small');
            l.textContent = texto;
            l.style.fontSize = '15px';
            l.style.fontWeight = '600';
            return l;
        };

        const inputMeta = document.createElement('input');
        inputMeta.type = 'text';
        inputMeta.value = '08:24';
        inputMeta.placeholder = '08:24';
        inputMeta.title = 'Meta total (ex.: 08:24) ou extra sobre 8h24 (ex.: +30, +0:40)';
        Object.assign(inputMeta.style, { width: '84px', padding: '2px 4px', border: '1px solid #b8c2cc', borderRadius: '4px' });

        const botaoMeta = document.createElement('button');
        botaoMeta.type = 'button';
        botaoMeta.textContent = 'Calcular';
        Object.assign(botaoMeta.style, {
            padding: '2px 8px', border: '1px solid #b8c2cc', borderRadius: '4px', background: '#ffffff', cursor: 'pointer'
        });

        // ─── Botoes rapidos ───
        // Meta total: 06:00 → intervalo de 15min | 08:24, 10:00 → intervalo de 1h06
        // NOVO v2.3: extra sobre a jornada de 8h24 (o +1:36 eh o maximo diario)
        const METAS_RAPIDAS = ['04:00', '06:00', '08:24', '10:00'];
        const EXTRAS_RAPIDOS = ['+0:30', '+1:00', '+1:36'];

        const todosBotoes = [];
        const criarGrupo = (valores, corAtiva) => {
            const grupo = document.createElement('div');
            Object.assign(grupo.style, { display: 'flex', gap: '4px' });
            valores.forEach(valor => {
                const b = document.createElement('button');
                b.type = 'button';
                b.textContent = valor;
                b.dataset.meta = valor;
                b.dataset.cor = corAtiva;
                Object.assign(b.style, {
                    padding: '2px 8px', border: '1px solid #b8c2cc', borderRadius: '4px',
                    background: '#e4e7eb', color: '#2c3e50', cursor: 'pointer', fontWeight: '600'
                });
                b.addEventListener('click', () => aplicarMeta(lerEntrada(valor).meta));
                grupo.appendChild(b);
                todosBotoes.push(b);
            });
            return grupo;
        };

        const grupoMetas = criarGrupo(METAS_RAPIDAS, '#c8552b');
        const grupoExtras = criarGrupo(EXTRAS_RAPIDOS, '#1e8e3e');

        // Meta em uso (em minutos). Os dois campos mostram a mesma meta:
        // o da meta em hh:mm (09:24) e o do extra em minutos acima de 8h24 (60).
        let metaAtual = JORNADA_REGULAR;
        const paraHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

        // Os tres campos andam juntos: meta (09:24), extra (60) e hora de saida (18:43).
        // origemSaida = a meta veio do campo "Sair às" (mostra quanto falta se ficar abaixo de 8h24)
        let origemSaida = false;
        let ultimoCampo = null; // ultimo campo digitado, usado pelo Calcular unico
        const aplicarMeta = (metaMin, veioDaSaida = false) => {
            ultimoCampo = null; // depois do calculo os tres campos ficam sincronizados
            metaAtual = metaMin;
            metaPersistida = metaMin;
            origemSaida = veioDaSaida;
            inputMeta.value = paraHHMM(metaMin);
            // positivo = extra, negativo = falta para 8h24 (ex.: 06:00 → -144)
            inputExtra.value = metaMin === JORNADA_REGULAR ? '' : String(metaMin - JORNADA_REGULAR);
            inputSaida.value = formatarHora(projetarSaida(metaMin));
            linhaResultadoSaida.textContent = '';
            atualizarMetaSaida();
        };

        // Destaca os botoes que correspondem a meta em uso; com extra, acende
        // o de meta e o de extra quando os dois coincidem (ex.: 10:00 e +1:36)
        const destacarBotaoMeta = () => {
            todosBotoes.forEach(b => {
                const ativo = lerEntrada(b.dataset.meta).meta === metaAtual;
                b.style.background = ativo ? b.dataset.cor : '#e4e7eb';
                b.style.color = ativo ? '#ffffff' : '#2c3e50';
                b.style.borderColor = ativo ? b.dataset.cor : '#b8c2cc';
            });
        };

        const criarLinha = (...filhos) => {
            const l = document.createElement('div');
            Object.assign(l.style, { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' });
            filhos.forEach(f => l.appendChild(f));
            return l;
        };

        // NOVO v2.3: modo inverso, informa a hora de saida e ve quanto de extra da
        const inputSaida = document.createElement('input');
        inputSaida.type = 'text';
        inputSaida.placeholder = '18:00';
        inputSaida.title = 'Hora em que pretende sair (hh:mm)';
        Object.assign(inputSaida.style, { width: '64px', padding: '2px 4px', border: '1px solid #b8c2cc', borderRadius: '4px' });

        // Botao Limpar: volta tudo para o estado inicial (meta 08:24, sem hora de saida)
        const botaoLimpar = document.createElement('button');
        botaoLimpar.type = 'button';
        botaoLimpar.textContent = 'Limpar';
        botaoLimpar.title = 'Voltar para a meta padrão de 8h24';
        Object.assign(botaoLimpar.style, {
            padding: '2px 8px', border: '1px solid #c0392b', borderRadius: '4px', background: '#ffffff',
            color: '#c0392b', cursor: 'pointer', fontWeight: '600'
        });

        // Extra livre: digita minutos (36) ou hh:mm (1:10) e calcula
        const inputExtra = document.createElement('input');
        inputExtra.type = 'text';
        inputExtra.placeholder = 'min';
        inputExtra.title = 'Extra sobre 8h24: minutos (ex.: 36) ou hh:mm (ex.: 1:10)';
        Object.assign(inputExtra.style, { width: '48px', padding: '2px 4px', border: '1px solid #b8c2cc', borderRadius: '4px' });

        const aplicarExtraLivre = () => {
            const bruto = inputExtra.value.trim().replace(/^\+/, '');
            const negativo = bruto.startsWith('-');
            const v = negativo ? bruto.slice(1) : bruto;
            let minutos = null;
            const hm = /^(\d{1,2}):(\d{2})$/.exec(v);
            if (hm && Number(hm[2]) <= 59) minutos = Number(hm[1]) * 60 + Number(hm[2]);
            else if (/^\d{1,3}$/.test(v)) minutos = Number(v);
            if (minutos === null || (negativo && minutos >= JORNADA_REGULAR)) {
                linhaResultadoMeta.textContent = 'Informe o extra em minutos (ex.: 36, ou -30 para negativo) ou hh:mm (ex.: 1:10).';
                linhaResultadoMeta.style.color = '#c0392b';
                return;
            }
            aplicarMeta(JORNADA_REGULAR + (negativo ? -minutos : minutos));
        };
        inputExtra.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') aplicarExtraLivre();
        });

        // NOVO v2.5: intervalo de almoco planejado (minutos ou h:mm). Depois de batido
        // o almoco, o campo mostra o intervalo real e fica travado.
        const inputIntervalo = document.createElement('input');
        inputIntervalo.type = 'text';
        Object.assign(inputIntervalo.style, { border: '1px solid #b8c2cc', borderRadius: '4px' });
        if (almocoGap) {
            inputIntervalo.value = `${Math.floor(almocoGap.duracao / 60)}:${String(almocoGap.duracao % 60).padStart(2, '0')}`;
            inputIntervalo.disabled = true;
            inputIntervalo.title = 'Intervalo já batido hoje (valor real)';
        } else {
            inputIntervalo.value = `${Math.floor(intervaloPlanejado / 60)}:${String(intervaloPlanejado % 60).padStart(2, '0')}`;
            inputIntervalo.title = 'Intervalo de almoço planejado: minutos (ex.: 90) ou h:mm (ex.: 1:30). Padrão 1:06';
        }

        const aplicarIntervalo = () => {
            const v = inputIntervalo.value.trim();
            let minutos = null;
            const hm = /^(\d{1,2})[:h](\d{2})$/i.exec(v);
            if (hm && Number(hm[2]) <= 59) minutos = Number(hm[1]) * 60 + Number(hm[2]);
            else if (/^\d{1,3}$/.test(v)) minutos = Number(v);
            if (minutos === null || minutos < 15 || minutos > 5 * 60) {
                linhaResultadoMeta.textContent = 'Informe o intervalo em minutos (ex.: 90) ou h:mm (ex.: 1:30), entre 0:15 e 5:00.';
                linhaResultadoMeta.style.color = '#c0392b';
                return;
            }
            intervaloPlanejado = minutos;
            gravarPref('intervalo', minutos);
            exibirProjecoesAutomaticas(); // redesenha com o novo intervalo, mantendo a meta
        };
        inputIntervalo.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') aplicarIntervalo();
        });

        // Direita, 2 linhas: (1) meta, intervalo e o Calcular unico | (2) extra, hora de saida e limpar
        const direita1 = criarLinha(criarLabel('Meta:'), grupoMetas, inputMeta, criarLabel('Intervalo:'), inputIntervalo, botaoMeta);
        const direita2 = criarLinha(criarLabel('Extra:'), grupoExtras, inputExtra, criarLabel('Sair às:'), inputSaida, botaoLimpar);
        // Controles compactos, para as 2 linhas caberem ao lado do texto
        [direita1, direita2].forEach(linha => linha.querySelectorAll('button, input').forEach(el => {
            el.style.fontSize = '15px';
            el.style.padding = '1px 6px';
        }));
        // Campos de preencher com letra maior e em negrito, para leitura facil
        [inputMeta, inputExtra, inputSaida, inputIntervalo].forEach(el => {
            el.style.fontSize = '15px';
            el.style.fontWeight = 'bold';
            el.style.color = '#2c3e50';
            el.style.textAlign = 'center';
        });
        inputIntervalo.style.width = '56px';
        if (inputIntervalo.disabled) {
            inputIntervalo.style.background = '#e9edf1';
            inputIntervalo.style.color = '#7f8c8d';
        }
        inputMeta.style.width = '64px';
        inputExtra.style.width = '56px';
        inputSaida.style.width = '64px';

        const linhaResultadoMeta = document.createElement('small');
        linhaResultadoMeta.style.display = 'block';

        const linhaResultadoSaida = document.createElement('small');
        linhaResultadoSaida.style.display = 'block';
        linhaResultadoSaida.style.marginTop = '2px';
        linhaResultadoSaida.style.fontSize = '14px';

        // Inverso de projetarSaida: dada a hora de saida, quanto sera trabalhado.
        // O intervalo pendente depende da meta (0 / 15min / 1h06), entao testa
        // da faixa maior para a menor ate achar a que fecha.
        const metaPelaSaida = (saidaMin) => {
            const base = saidaMin - inicioMin - somaGapsFechados;
            for (const faixa of [JORNADA_REGULAR, 6 * 60, 4 * 60]) {
                const meta = base - intervaloPendente(faixa);
                if (meta > obterIntervaloLimiteInferior(faixa)) return meta;
            }
            return base - intervaloPendente(4 * 60);
        };
        // limite inferior de cada faixa de intervalo (>6h → 1h06, >4h → 15min, resto → 0)
        const obterIntervaloLimiteInferior = (faixa) => faixa === JORNADA_REGULAR ? 6 * 60 : (faixa === 6 * 60 ? 4 * 60 : -Infinity);

        const atualizarSaidaExtra = () => {
            const m = /^(\d{1,2}):(\d{2})$/.exec(inputSaida.value.trim());
            if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
                linhaResultadoSaida.textContent = inputSaida.value.trim() ? 'Informe a hora de saída no formato hh:mm (ex.: 18:00).' : '';
                linhaResultadoSaida.style.color = '#c0392b';
                return;
            }
            const saidaMin = Number(m[1]) * 60 + Number(m[2]);
            const meta = metaPelaSaida(saidaMin);
            if (meta <= 0) {
                linhaResultadoSaida.textContent = `Saindo às ${formatarHora(saidaMin)} não dá tempo trabalhado.`;
                linhaResultadoSaida.style.color = '#c0392b';
                return;
            }
            // atualiza meta e extra a partir da hora de saida; o resultado sai na linha da meta
            aplicarMeta(meta, true);
        };

        inputSaida.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') atualizarSaidaExtra();
        });

        // CORRECAO v2.0: a calculadora de meta tambem usa o intervalo real
        // NOVO v2.3: aceita "+extra" e avisa quando passa do limite do dia
        const atualizarMetaSaida = () => {
            destacarBotaoMeta();
            const meta = metaAtual;
            const extra = meta > JORNADA_REGULAR ? meta - JORNADA_REGULAR : null;
            const rotuloIntervalo = almocoGap ? 'intervalo real' : 'intervalo previsto';
            const rotuloMeta = extra !== null
                ? `8h24m + ${formatarMinutos(extra)} extra (total ${formatarMinutos(meta)})`
                : `Meta ${formatarMinutos(meta)}`;
            let texto = `${rotuloMeta}: saída às ${formatarHora(projetarSaida(meta))} (${rotuloIntervalo} ${formatarMinutos(intervaloUsado(meta))}).`;

            // Abaixo de 8h24 (ex.: botoes 04:00 e 06:00, ou sair cedo) o dia fica negativo no banco
            const faltando = meta < JORNADA_REGULAR;
            if (faltando) texto += ` Negativo: ${formatarMinutos(meta - JORNADA_REGULAR)} no banco.`;

            // Aviso: intervalo planejado abaixo de 1h numa jornada de mais de 6h
            const intervaloCurto = !almocoGap && meta > 6 * 60 && intervaloPendente(meta) < 60;
            if (intervaloCurto) texto += ' ⚠️ Intervalo abaixo de 1h.';

            if (faltando || intervaloCurto) {
                linhaResultadoMeta.style.color = '#c0392b';
            } else if (meta > metaLimiteFinal) {
                texto += ` ⚠️ Passa do limite de hoje (máx. ${formatarMinutos(Math.max(0, metaLimiteFinal - JORNADA_REGULAR))} de extra, saída até ${formatarHora(projSaidaLimite)}).`;
                linhaResultadoMeta.style.color = '#c0392b';
            } else {
                linhaResultadoMeta.style.color = '#2c3e50';
            }
            linhaResultadoMeta.textContent = texto;
            linhaResultadoMeta.style.fontSize = '14px';
        };

        // Calcular da meta: aceita "09:24" ou "+60"; os dois campos se atualizam juntos
        const calcularPelaMeta = () => {
            const entrada = lerEntrada(inputMeta.value);
            if (entrada === null || entrada.meta <= 0) {
                linhaResultadoMeta.textContent = 'Informe a meta no formato hh:mm (ex.: 06:00, 08:24).';
                linhaResultadoMeta.style.color = '#c0392b';
                return;
            }
            aplicarMeta(entrada.meta);
        };
        inputMeta.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') calcularPelaMeta();
        });

        // Calcular unico: usa o ultimo campo que foi digitado (Meta, Extra ou Sair às).
        // Como os tres andam juntos, sem edicao pendente ele recalcula pela meta.
        [inputMeta, inputExtra, inputSaida, inputIntervalo].forEach(campo => {
            campo.addEventListener('input', () => { ultimoCampo = campo; });
        });
        botaoMeta.addEventListener('click', () => {
            if (ultimoCampo === inputIntervalo) aplicarIntervalo();
            else if (ultimoCampo === inputExtra) aplicarExtraLivre();
            else if (ultimoCampo === inputSaida) atualizarSaidaExtra();
            else calcularPelaMeta();
        });
        aplicarMeta(metaPersistida ?? JORNADA_REGULAR);

        // Limpar: meta 8h24 e intervalo padrao 1h06
        botaoLimpar.addEventListener('click', () => {
            if (intervaloPlanejado !== INTERVALO_FIXO) {
                intervaloPlanejado = INTERVALO_FIXO;
                gravarPref('intervalo', INTERVALO_FIXO);
                metaPersistida = JORNADA_REGULAR;
                exibirProjecoesAutomaticas();
            } else {
                aplicarMeta(JORNADA_REGULAR);
            }
        });

        const linhaSaldoBH = document.createElement('div');
        Object.assign(linhaSaldoBH.style, { fontSize: '14px', whiteSpace: 'nowrap', alignSelf: 'flex-end' });
        linhaSaldoBH.innerHTML = `📊 Banco de Horas: <a href="${BH_URL}" target="_blank" style="text-decoration:none;"><span id="bh-saldo" style="color:#555;">buscando...</span></a>`;

        // Rodape: resultados dos calculos a esquerda, banco de horas a direita
        const colunaResultados = document.createElement('div');
        colunaResultados.style.minWidth = '0';
        colunaResultados.appendChild(linhaResultadoMeta);
        colunaResultados.appendChild(linhaResultadoSaida);

        const rodape = document.createElement('div');
        Object.assign(rodape.style, LINHA_INTEIRA, {
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '12px',
            borderTop: '1px solid #d8dee4', paddingTop: '6px'
        });
        rodape.appendChild(colunaResultados);
        rodape.appendChild(linhaSaldoBH);

        // Montagem: bloco de texto (esquerda) ao lado do bloco de controles (direita)
        const montarColuna = (itens, estilos) => {
            const c = document.createElement('div');
            Object.assign(c.style, { display: 'flex', flexDirection: 'column', gap: '4px' }, estilos);
            itens.filter(Boolean).forEach(i => c.appendChild(i));
            return c;
        };
        // Cada linha de texto nao quebra; se a janela for estreita, os controles descem
        // para baixo do texto (flex-wrap) em vez de espremer o texto.
        [esquerda1, esquerda2, esquerda3].filter(Boolean).forEach(e => { e.style.whiteSpace = 'nowrap'; });
        const blocoTexto = montarColuna([esquerda1, esquerda2, esquerda3], { flex: '1 0 auto', gap: '6px' });
        const blocoControles = montarColuna([direita1, direita2], { flex: '0 1 auto', alignItems: 'flex-end', gap: '6px', marginLeft: 'auto' });
        const topo = document.createElement('div');
        Object.assign(topo.style, { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px 16px' });
        topo.appendChild(blocoTexto);
        topo.appendChild(blocoControles);

        if (celulaAvisos) box.appendChild(celulaAvisos);
        box.appendChild(topo);
        box.appendChild(rodape);

        const container = obterContainerRegistros();
        if (!container) return;

        container.querySelectorAll('.he-projecoes-box, .he-credit-header').forEach(el => el.remove());

        const creditFooter = document.createElement('div');
        creditFooter.className = 'he-credit-header';
        Object.assign(creditFooter.style, {
            fontSize: '12px', color: '#d3d3d3', marginTop: '4px', display: 'grid',
            gridTemplateColumns: '1fr auto', alignItems: 'center', gap: '8px'
        });
        creditFooter.innerHTML = `<span style="text-align:left;">Desenvolvido por Arcenal e RBA</span><span style="text-align:right;white-space:nowrap;"><button type="button" class="he-toggle"></button> <span class="he-versao" style="font-weight:bold;cursor:help;text-decoration:underline dotted;">v${VERSION}</span></span>`;
        creditFooter.querySelector('.he-versao').title = NOTAS_VERSAO;

        // NOVO v2.5: botao para esconder/mostrar tudo o que o script coloca na pagina
        const botaoToggle = creditFooter.querySelector('.he-toggle');
        Object.assign(botaoToggle.style, {
            fontSize: '12px', padding: '0 8px', border: '1px solid #b8c2cc', borderRadius: '4px',
            background: '#ffffff', color: '#1a5276', cursor: 'pointer', fontWeight: '600'
        });
        const atualizarRotuloToggle = () => {
            botaoToggle.textContent = estaOculto() ? '👁 Mostrar calculadora' : 'Esconder';
            botaoToggle.title = estaOculto() ? 'Mostrar os cálculos de horas extras' : 'Esconder os cálculos de horas extras desta página';
        };
        botaoToggle.addEventListener('click', () => {
            definirOculto(!estaOculto());
            atualizarRotuloToggle();
        });
        atualizarRotuloToggle();

        const heOriginal = container.querySelector('.he-total-extras');
        if (heOriginal) heOriginal.replaceWith(box);
        else container.insertBefore(box, container.firstChild);
        container.insertBefore(creditFooter, box);

        if (saldoCache !== null) mostrarSaldo(saldoCache);
        else buscarSaldoBancoHoras();
    };

    // ════════════════════════════════════════════════════════════
    //  Saldo do Banco de Horas
    // ════════════════════════════════════════════════════════════

    // Converte o texto apos "Saldo atual" em minutos.
    // Aceita "-12:34", "12h34", "-12,57" (decimal em horas) e "12".
    const parseSaldo = (texto) => {
        const apos = /saldo\s*atual\s*:?\s*([\s\S]*)/i.exec(texto);
        if (!apos) return null;
        const t = apos[1].replace(/\s+/g, ' ').replace(/−/g, '-').trim();

        const hhmm = /([-+]?)\s*(\d{1,4})\s*[:h]\s*(\d{2})/.exec(t);
        if (hhmm) {
            const min = Number(hhmm[2]) * 60 + Number(hhmm[3]);
            return hhmm[1] === '-' ? -min : min;
        }
        const dec = /([-+]?\d+(?:[.,]\d+)?)/.exec(t);
        if (dec) return Math.round(parseFloat(dec[1].replace(',', '.')) * 60);
        return null;
    };

    // Procura o menor elemento que contem "Saldo atual" e um valor apos o rotulo
    const extrairSaldoDoDocumento = (doc) => {
        if (!doc || !doc.body) return null;
        const preferidos = Array.from(doc.querySelectorAll('.absis-central-banco'));
        const todos = Array.from(doc.body.querySelectorAll('*'));
        const candidatos = [...preferidos, ...todos]
            .filter(el => /saldo\s*atual/i.test(el.textContent || ''))
            .sort((a, b) => a.textContent.length - b.textContent.length);
        for (const el of candidatos) {
            const v = parseSaldo(el.textContent);
            if (v !== null) return v;
        }
        return null;
    };

    const mostrarSaldo = (minutos) => {
        saldoCache = minutos;
        const span = document.getElementById('bh-saldo');
        if (!span) return;
        span.textContent = formatarMinutos(minutos);
        span.style.color = minutos < 0 ? '#c0392b' : '#1e8e3e';
        span.style.fontWeight = 'bold';
    };

    const mostrarErroSaldo = (msg) => {
        const span = document.getElementById('bh-saldo');
        if (span) span.innerHTML = `${msg} — <a href="${BH_URL}" target="_blank" style="color:#1a73e8;">abrir página</a>`;
    };

    // Fallback: carrega a pagina num iframe oculto (executa o JS da pagina,
    // caso o saldo seja preenchido via AJAX e nao venha no HTML do fetch)
    const buscarSaldoViaIframe = () => new Promise((resolve) => {
        const iframe = document.createElement('iframe');
        iframe.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden;';
        iframe.src = BH_URL;
        let tentativas = 0;
        const finalizar = (v) => { clearInterval(timer); iframe.remove(); resolve(v); };
        const timer = setInterval(() => {
            tentativas++;
            try {
                const v = extrairSaldoDoDocumento(iframe.contentDocument);
                if (v !== null) return finalizar(v);
            } catch (e) { /* ainda carregando */ }
            if (tentativas >= 30) finalizar(null); // ~15s
        }, 500);
        document.body.appendChild(iframe);
    });

    const buscarSaldoBancoHoras = async () => {
        try {
            const r = await fetch(BH_URL, { credentials: 'same-origin' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            if (!/BancoDeHoras/i.test(r.url)) {
                mostrarErroSaldo('sessão expirada');
                return;
            }
            const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
            let saldo = extrairSaldoDoDocumento(doc);
            if (saldo === null) saldo = await buscarSaldoViaIframe();

            if (saldo !== null) mostrarSaldo(saldo);
            else mostrarErroSaldo('não encontrado');
        } catch (e) {
            console.warn('[Calculos HE] erro ao buscar banco de horas:', e);
            mostrarErroSaldo('erro ao buscar');
        }
    };

    // ════════════════════════════════════════════════════════════
    //  Inicializacao: espera a tabela carregar (ate 20s)
    // ════════════════════════════════════════════════════════════
    const iniciar = () => {
        aplicarEstiloOculto();
        calcularHoras();
        exibirProjecoesAutomaticas();
    };

    let esperas = 0;
    const aguardarTabela = setInterval(() => {
        esperas++;
        const tabela = obterTabelaRegistros();
        const pronta = tabela && tabela.querySelector('tbody tr td span');
        if (pronta || esperas >= 40) {
            clearInterval(aguardarTabela);
            if (pronta) iniciar();
        }
    }, 500);
})();
