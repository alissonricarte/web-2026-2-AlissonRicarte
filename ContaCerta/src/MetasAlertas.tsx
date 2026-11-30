import { useCallback, useEffect, useRef, useState } from "react";
import { CATEGORIAS, type Categoria, type Despesa } from "./DespesasApi";
import SeletorMes, { nomePeriodo } from "./SeletorMes";

/* =========================================================
   REGRAS
========================================================= */

/** Variação (para mais ou para menos) a partir da qual vira alerta: 20%. */
const LIMITE_VARIACAO = 0.2;
/** A partir de 80% da meta o usuário recebe um aviso de que está perto do limite. */
const LIMITE_PROXIMO_DA_META = 0.8;

export type Metas = Partial<Record<Categoria, number>>;

function moeda(valor: number): string {
    return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Período mais recente com despesas; sem despesas, o mês atual. */
export function periodoReferencia(despesas: Despesa[]): string {
    const periodos = despesas.map((d) => d.periodo).filter(Boolean).sort();
    if (periodos.length > 0) return periodos[periodos.length - 1];
    const hoje = new Date();
    return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
}

function gastoNoPeriodo(despesas: Despesa[], categoria: Categoria, periodo: string): number {
    return despesas
        .filter((d) => d.categoria === categoria && d.periodo === periodo)
        .reduce((soma, d) => soma + d.valor, 0);
}

/* =========================================================
   ALERTAS (calculados, não são salvos em lugar nenhum)
========================================================= */

export interface Alerta {
    id: string;
    tipo: "meta" | "variacao";
    nivel: "perigo" | "atencao" | "info";
    titulo: string;
    texto: string;
}

const ORDEM_NIVEL = { perigo: 0, atencao: 1, info: 2 } as const;

export function calcularAlertas(despesas: Despesa[], metas: Metas): Alerta[] {
    if (despesas.length === 0) return [];

    const periodo = periodoReferencia(despesas);
    const mesExtenso = nomePeriodo(periodo).toLowerCase();
    const alertas: Alerta[] = [];

    for (const categoria of CATEGORIAS) {
        // 1) Metas: gasto do período de referência contra o limite definido.
        const limite = metas[categoria];
        const gasto = gastoNoPeriodo(despesas, categoria, periodo);

        if (limite && gasto > 0) {
            const uso = gasto / limite;

            if (uso > 1) {
                alertas.push({
                    id: `meta-${categoria}`,
                    tipo: "meta",
                    nivel: "perigo",
                    titulo: `Meta de ${categoria} estourada`,
                    texto: `Em ${mesExtenso} você gastou ${moeda(gasto)}, ${moeda(gasto - limite)} acima da meta de ${moeda(limite)}.`,
                });
            } else if (uso >= LIMITE_PROXIMO_DA_META) {
                alertas.push({
                    id: `meta-${categoria}`,
                    tipo: "meta",
                    nivel: "atencao",
                    titulo: `${categoria} perto do limite da meta`,
                    texto: `Em ${mesExtenso} você já usou ${Math.round(uso * 100)}% da meta de ${moeda(limite)} (${moeda(gasto)}).`,
                });
            }
        }

        // 2) Variação: período de referência contra a média dos meses anteriores da categoria.
        if (gasto > 0) {
            const totaisAnteriores = new Map<string, number>();
            for (const d of despesas) {
                if (d.categoria === categoria && d.periodo < periodo) {
                    totaisAnteriores.set(d.periodo, (totaisAnteriores.get(d.periodo) ?? 0) + d.valor);
                }
            }

            if (totaisAnteriores.size > 0) {
                const media = [...totaisAnteriores.values()].reduce((a, b) => a + b, 0) / totaisAnteriores.size;
                const variacao = media > 0 ? (gasto - media) / media : 0;

                if (Math.abs(variacao) >= LIMITE_VARIACAO) {
                    const subiu = variacao > 0;
                    alertas.push({
                        id: `variacao-${categoria}`,
                        tipo: "variacao",
                        nivel: subiu ? "atencao" : "info",
                        titulo: `${categoria} ${subiu ? "subiu" : "caiu"} ${Math.round(Math.abs(variacao) * 100)}%`,
                        texto: `Em ${mesExtenso} foram ${moeda(gasto)}, contra uma média de ${moeda(media)} nos meses anteriores.`,
                    });
                }
            }
        }
    }

    return alertas.sort((a, b) => ORDEM_NIVEL[a.nivel] - ORDEM_NIVEL[b.nivel]);
}

/* =========================================================
   CONTEXTO PARA O ASSISTENTE (despesas + metas + alertas)
========================================================= */

/**
 * Retrato dos dados do usuário que vai junto de cada mensagem do chat.
 * O WebSocket do API Gateway aceita mensagens de até ~32 KB, então se houver
 * despesas demais mandamos só as mais recentes (o total real vai em totalDespesas).
 */
export function montarContextoAssistente(despesas: Despesa[], metas: Metas, alertas: Alerta[]) {
    const ordenadas = [...despesas].sort((a, b) => b.periodo.localeCompare(a.periodo));

    const montar = (quantas: number) => ({
        periodoReferencia: periodoReferencia(despesas),
        totalDespesas: despesas.length,
        despesas: ordenadas.slice(0, quantas).map((d) => ({
            categoria: d.categoria,
            descricao: d.descricao,
            valor: d.valor,
            periodo: d.periodo,
        })),
        metas,
        alertas: alertas.map((a) => ({ nivel: a.nivel, titulo: a.titulo, texto: a.texto })),
    });

    let quantas = 150;
    let contexto = montar(quantas);
    while (JSON.stringify(contexto).length > 20000 && quantas > 10) {
        quantas = Math.floor(quantas / 2);
        contexto = montar(quantas);
    }
    return contexto;
}

/* =========================================================
   METAS: salvas na conta (DynamoDB), uma por categoria e por usuário
========================================================= */

const API_METAS = "https://api.alisson.feliz.web.ufersa.dev.br/goals";

/** Lê as metas que ficavam só no navegador (versão antiga), para migrá-las uma vez. */
function lerMetasLocais(email: string): Metas {
    try {
        const bruto = localStorage.getItem(`contacerta:metas:${email.toLowerCase()}`);
        return bruto ? (JSON.parse(bruto) as Metas) : {};
    } catch {
        return {};
    }
}

export function useMetas(obterToken: () => Promise<string | null>, email: string | null) {
    const [metas, setMetas] = useState<Metas>({});
    const [erro, setErro] = useState("");
    const metasRef = useRef<Metas>({});

    const requisicao = useCallback(
        async (init: RequestInit = {}) => {
            const token = await obterToken();
            if (!token) throw new Error("Sessão expirada. Entre novamente na sua conta.");

            let resposta: Response;
            try {
                resposta = await fetch(API_METAS, {
                    ...init,
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: token,
                        ...init.headers,
                    },
                });
            } catch {
                throw new Error("Não foi possível conectar à API de metas.");
            }

            const dados = await resposta.json().catch(() => ({}));
            if (!resposta.ok) throw new Error(dados.erro ?? `Erro na API (${resposta.status}).`);
            return dados;
        },
        [obterToken]
    );

    // Carrega as metas da conta quando o usuário entra (e limpa quando sai).
    useEffect(() => {
        if (!email) {
            metasRef.current = {};
            setMetas({});
            setErro("");
            return;
        }

        let cancelado = false;

        (async () => {
            try {
                setErro("");
                const dados = await requisicao();
                if (cancelado) return;

                let carregadas: Metas = dados.metas ?? {};

                // Primeira vez com a API: sobe para a conta as metas antigas do navegador.
                if (Object.keys(carregadas).length === 0) {
                    const locais = lerMetasLocais(email);
                    if (Object.keys(locais).length > 0) {
                        await requisicao({ method: "PUT", body: JSON.stringify({ metas: locais }) });
                        carregadas = locais;
                    }
                }

                if (cancelado) return;
                metasRef.current = carregadas;
                setMetas(carregadas);
            } catch (e) {
                if (!cancelado) {
                    setErro(e instanceof Error ? e.message : "Não foi possível carregar as metas.");
                }
            }
        })();

        return () => {
            cancelado = true;
        };
    }, [email, requisicao]);

    const definirMeta = useCallback(
        async (categoria: Categoria, valor: number | null) => {
            const anterior = metasRef.current;
            const novo = { ...anterior };
            if (valor === null) delete novo[categoria];
            else novo[categoria] = valor;

            // Atualiza a tela na hora e desfaz se a API recusar.
            metasRef.current = novo;
            setMetas(novo);
            setErro("");

            try {
                await requisicao({ method: "PUT", body: JSON.stringify({ metas: novo }) });
            } catch (e) {
                metasRef.current = anterior;
                setMetas(anterior);
                setErro(e instanceof Error ? e.message : "Não foi possível salvar a meta.");
            }
        },
        [requisicao]
    );

    return { metas, erro, definirMeta };
}

/* =========================================================
   TELA DE METAS
========================================================= */

interface PaginaMetasProps {
    despesas: Despesa[];
    carregando: boolean;
    metas: Metas;
    erro?: string;
    definirMeta: (categoria: Categoria, valor: number | null) => void;
}

export function PaginaMetas({ despesas, carregando, metas, erro, definirMeta }: PaginaMetasProps) {
    const [periodoEscolhido, setPeriodoEscolhido] = useState<string | null>(null);
    const periodo = periodoEscolhido ?? periodoReferencia(despesas);

    const campo =
        "w-full rounded-lg border border-slate-300 px-4 py-3 text-sm outline-none focus:border-blue-500";

    return (
        <div>
            <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-extrabold text-blue-950">Metas</h1>
                    <p className="mt-1 text-slate-500">
                        Defina um limite mensal de gasto por categoria e acompanhe se está sendo cumprido.
                    </p>
                </div>

                <div className="w-full sm:w-72">
                    <label className="mb-2 block text-sm font-bold text-slate-700">Acompanhar período</label>
                    <SeletorMes
                        value={periodo}
                        onChange={(v) => v && setPeriodoEscolhido(v)}
                        className={campo}
                    />
                </div>
            </div>

            {erro && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{erro}</p>}

            {carregando && despesas.length === 0 && (
                <p className="mt-6 text-sm text-slate-500">Carregando despesas...</p>
            )}

            <div className="mt-8 grid gap-4 lg:grid-cols-2">
                {CATEGORIAS.map((categoria) => (
                    <LinhaMeta
                        key={categoria}
                        categoria={categoria}
                        gasto={gastoNoPeriodo(despesas, categoria, periodo)}
                        meta={metas[categoria] ?? null}
                        aoSalvar={(v) => definirMeta(categoria, v)}
                        aoRemover={() => definirMeta(categoria, null)}
                    />
                ))}
            </div>

            <p className="mt-6 text-xs text-slate-400">
                As metas ficam salvas na sua conta e aparecem em qualquer navegador.
            </p>
        </div>
    );
}

function textoDaMeta(meta: number | null): string {
    return meta === null ? "" : String(meta).replace(".", ",");
}

function LinhaMeta({
    categoria,
    gasto,
    meta,
    aoSalvar,
    aoRemover,
}: {
    categoria: Categoria;
    gasto: number;
    meta: number | null;
    aoSalvar: (valor: number) => void;
    aoRemover: () => void;
}) {
    const [rascunho, setRascunho] = useState(textoDaMeta(meta));
    const [erro, setErro] = useState("");

    useEffect(() => {
        setRascunho(textoDaMeta(meta));
        setErro("");
    }, [meta]);

    function salvar() {
        const numero = Number(rascunho.replace(",", "."));
        if (!Number.isFinite(numero) || numero <= 0) {
            setErro("Informe um valor maior que zero.");
            return;
        }
        setErro("");
        aoSalvar(numero);
    }

    const uso = meta ? gasto / meta : 0;
    const estourou = meta !== null && uso > 1;
    const perto = meta !== null && !estourou && uso >= LIMITE_PROXIMO_DA_META;

    const corBarra = estourou ? "bg-red-500" : perto ? "bg-amber-500" : "bg-green-500";
    const status = meta === null
        ? "Sem meta definida"
        : estourou
            ? `Meta estourada: ${moeda(gasto - meta)} acima`
            : perto
                ? `Perto do limite: restam ${moeda(meta - gasto)}`
                : `Dentro da meta: restam ${moeda(meta - gasto)}`;
    const corStatus = estourou ? "text-red-600" : perto ? "text-amber-600" : "text-slate-500";

    return (
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-baseline justify-between gap-3">
                <h2 className="font-extrabold text-blue-950">{categoria}</h2>
                <span className="text-sm text-slate-500">
                    Gasto: <strong className="text-blue-950">{moeda(gasto)}</strong>
                </span>
            </div>

            <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-slate-100">
                <div
                    className={`h-full rounded-full transition-all ${corBarra}`}
                    style={{ width: `${meta ? Math.min(100, uso * 100) : 0}%` }}
                />
            </div>
            <p className={`mt-2 text-xs font-semibold ${corStatus}`}>
                {status}
                {meta !== null && ` (${Math.round(uso * 100)}% de ${moeda(meta)})`}
            </p>

            <div className="mt-4 flex gap-2">
                <input
                    value={rascunho}
                    onChange={(e) => setRascunho(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && salvar()}
                    inputMode="decimal"
                    placeholder="Meta mensal (R$)"
                    aria-label={`Meta mensal de ${categoria}`}
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
                />
                <button
                    type="button"
                    onClick={salvar}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-blue-700"
                >
                    Salvar
                </button>
                {meta !== null && (
                    <button
                        type="button"
                        onClick={aoRemover}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-red-600 transition hover:bg-slate-50"
                    >
                        Remover
                    </button>
                )}
            </div>
            {erro && <p className="mt-2 text-xs text-red-600">{erro}</p>}
        </div>
    );
}

/* =========================================================
   TELA DE ALERTAS
========================================================= */

const ESTILO_NIVEL: Record<Alerta["nivel"], { caixa: string; icone: string; rotulo: string }> = {
    perigo: { caixa: "border-red-200 bg-red-50", icone: "bg-red-500", rotulo: "Urgente" },
    atencao: { caixa: "border-amber-200 bg-amber-50", icone: "bg-amber-500", rotulo: "Atenção" },
    info: { caixa: "border-blue-200 bg-blue-50", icone: "bg-blue-500", rotulo: "Informativo" },
};

export function PaginaAlertas({
    alertas,
    despesas,
    carregando,
}: {
    alertas: Alerta[];
    despesas: Despesa[];
    carregando: boolean;
}) {
    const periodo = periodoReferencia(despesas);

    return (
        <div>
            <h1 className="text-2xl font-extrabold text-blue-950">Alertas</h1>
            <p className="mt-1 text-slate-500">
                Avisos sobre variações significativas nas suas despesas e sobre as metas que você definiu.
            </p>

            {despesas.length > 0 && (
                <p className="mt-1 text-sm text-slate-400">
                    Período analisado: {nomePeriodo(periodo)}. Variações a partir de{" "}
                    {Math.round(LIMITE_VARIACAO * 100)}% sobre a média dos meses anteriores e metas a partir de{" "}
                    {Math.round(LIMITE_PROXIMO_DA_META * 100)}% de uso geram alerta.
                </p>
            )}

            {carregando && despesas.length === 0 ? (
                <p className="mt-8 text-sm text-slate-500">Carregando despesas...</p>
            ) : alertas.length === 0 ? (
                <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
                    <p className="font-semibold text-slate-600">Nenhum alerta no momento.</p>
                    <p className="mt-1 text-sm text-slate-500">
                        {despesas.length === 0
                            ? "Cadastre despesas para começar a receber alertas."
                            : "Suas despesas estão dentro do esperado e das metas definidas."}
                    </p>
                </div>
            ) : (
                <ul className="mt-8 space-y-3">
                    {alertas.map((a) => {
                        const estilo = ESTILO_NIVEL[a.nivel];
                        return (
                            <li key={a.id} className={`flex gap-4 rounded-2xl border p-5 ${estilo.caixa}`}>
                                <span
                                    aria-hidden
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-extrabold text-white ${estilo.icone}`}
                                >
                                    !
                                </span>
                                <div>
                                    <p className="font-bold text-blue-950">
                                        {a.titulo}{" "}
                                        <span className="ml-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                                            {estilo.rotulo}
                                        </span>
                                    </p>
                                    <p className="mt-1 text-sm text-slate-600">{a.texto}</p>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}