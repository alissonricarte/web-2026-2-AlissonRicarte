
import { useCallback, useEffect, useState, type FormEvent } from "react";

const API_DESPESAS = "https://api.alisson.feliz.web.ufersa.dev.br/expenses";

export type Categoria =
  | "Água"
  | "Energia"
  | "Internet"
  | "Telefone"
  | "Gás"
  | "Condomínio"
  | "Outros";

export interface Despesa {
  id: string;
  categoria: Categoria;
  descricao: string;
  valor: number;
  periodo: string;
}


const CATEGORIAS: Categoria[] = [
  "Água",
  "Energia",
  "Internet",
  "Telefone",
  "Gás",
  "Condomínio",
  "Outros",
];

/**
 * Hook único com o estado das despesas. Fica no App, então a tela de Início
 * e a tela de Despesas leem exatamente a mesma lista.
 */
export function useDespesas(
  obterToken: () => Promise<string | null>,
  ativo: boolean
) {
  const [despesas, setDespesas] = useState<Despesa[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");

  const requisicao = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const token = await obterToken();

      if (!token) {
        throw new Error("Sessão expirada. Entre novamente na sua conta.");
      }

      const resposta = await fetch(url, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: token,
          ...init.headers,
        },
      });

      const dados = await resposta.json().catch(() => ({}));

      if (!resposta.ok) {
        throw new Error(dados.erro ?? `Erro na API (${resposta.status}).`);
      }

      return dados;
    },
    [obterToken]
  );

  /** GET /expenses */
  const recarregar = useCallback(async () => {
    setErro("");
    setCarregando(true);

    try {
      const dados = await requisicao(API_DESPESAS);

      setDespesas(
        (dados.despesas ?? []).map((d: any) => ({
          id: d.id ?? d.expenseId,
          categoria: d.categoria,
          descricao: d.descricao ?? "",
          valor: Number(d.valor),
          periodo: d.periodo,
        }))
      );
    } catch (e) {
      setErro(
        e instanceof Error ? e.message : "Não foi possível carregar as despesas."
      );
    } finally {
      setCarregando(false);
    }
  }, [requisicao]);

  // Carrega assim que o usuário loga (e limpa quando sai).
  useEffect(() => {
    if (ativo) {
      void recarregar();
    } else {
      setDespesas([]);
      setErro("");
    }
  }, [ativo, recarregar]);

  /** POST /expenses */
  const cadastrar = useCallback(
    async (nova: Omit<Despesa, "id">) => {
      setErro("");

      try {
        await requisicao(API_DESPESAS, {
          method: "POST",
          body: JSON.stringify(nova),
        });
        await recarregar();
        return true;
      } catch (e) {
        setErro(
          e instanceof Error
            ? e.message
            : "Não foi possível cadastrar a despesa."
        );
        return false;
      }
    },
    [requisicao, recarregar]
  );

  /** DELETE /expenses/{id} */
  const excluir = useCallback(
    async (id: string) => {
      setErro("");

      try {
        await requisicao(`${API_DESPESAS}/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        setDespesas((atuais) => atuais.filter((d) => d.id !== id));
      } catch (e) {
        setErro(
          e instanceof Error ? e.message : "Não foi possível excluir a despesa."
        );
      }
    },
    [requisicao]
  );

  return { despesas, carregando, erro, recarregar, cadastrar, excluir };
}

interface Props {
  despesas: Despesa[];
  carregando: boolean;
  erro: string;
  recarregar: () => Promise<void>;
  cadastrar: (nova: Omit<Despesa, "id">) => Promise<boolean>;
  excluir: (id: string) => Promise<void>;
}

export default function DespesasApi({
  despesas,
  carregando,
  erro: erroApi,
  recarregar,
  cadastrar: cadastrarNaApi,
  excluir,
}: Props) {
  const [categoria, setCategoria] = useState<Categoria | "">("");
  const [descricao, setDescricao] = useState("");
  const [valor, setValor] = useState("");
  const [periodo, setPeriodo] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erroForm, setErroForm] = useState("");
  const erro = erroForm || erroApi;

  async function cadastrar(e: FormEvent) {
    e.preventDefault();
    setErroForm("");

    const numero = Number(valor.replace(",", "."));

    if (!categoria || !periodo || !Number.isFinite(numero) || numero <= 0) {
      setErroForm("Informe categoria, valor maior que zero e período.");
      return;
    }

    setSalvando(true);
    const ok = await cadastrarNaApi({
      categoria,
      descricao: descricao.trim(),
      valor: numero,
      periodo,
    });
    setSalvando(false);

    if (ok) {
      setCategoria("");
      setDescricao("");
      setValor("");
      setPeriodo("");
    }
  }

  const campo =
    "w-full rounded-lg border border-slate-300 px-4 py-3 text-sm outline-none focus:border-blue-500";

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(300px,0.9fr)_minmax(0,1.1fr)]">
      <form
        onSubmit={cadastrar}
        className="h-fit rounded-2xl border border-slate-200 bg-white p-6"
      >
        <h2 className="text-lg font-extrabold text-blue-950">
          Nova despesa
        </h2>

        <div className="mt-5 space-y-4">
          <div>
            <label className="mb-2 block text-sm font-bold text-slate-700">
              Categoria
            </label>

            <select
              required
              value={categoria}
              onChange={(e) =>
                setCategoria(e.target.value as Categoria | "")
              }
              className={campo}
            >
              <option value="">Selecione...</option>

              {CATEGORIAS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-2 block text-sm font-bold text-slate-700">
              Descrição
            </label>

            <input
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              placeholder="Ex: Fatura de fevereiro"
              className={campo}
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-bold text-slate-700">
              Valor (R$)
            </label>

            <input
              required
              value={valor}
              onChange={(e) => setValor(e.target.value)}
              inputMode="decimal"
              placeholder="0,00"
              className={campo}
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-bold text-slate-700">
              Período de referência
            </label>

            <input
              required
              type="month"
              value={periodo}
              onChange={(e) => setPeriodo(e.target.value)}
              className={campo}
            />
          </div>

          <button
            type="submit"
            disabled={salvando}
            className="w-full rounded-xl bg-blue-600 py-3 font-bold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {salvando ? "Salvando..." : "Cadastrar despesa"}
          </button>
        </div>
      </form>

      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-extrabold text-blue-950">
            Histórico
          </h2>

          <button
            type="button"
            onClick={() => void recarregar()}
            className="text-sm font-semibold text-blue-600"
          >
            Atualizar
          </button>
        </div>

        {erro && (
          <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {erro}
          </p>
        )}

        {carregando ? (
          <p className="mt-6 text-sm text-slate-500">
            Carregando despesas...
          </p>
        ) : despesas.length === 0 ? (
          <p className="mt-6 text-sm text-slate-500">
            Nenhuma despesa cadastrada ainda.
          </p>
        ) : (
          <ul className="mt-5 divide-y divide-slate-100">
            {despesas.map((d) => (
              <li
                key={d.id}
                className="flex items-center justify-between gap-4 py-4"
              >
                <div>
                  <p className="font-bold text-blue-950">
                    {d.categoria} • {d.periodo}
                  </p>

                  <p className="text-xs text-slate-500">
                    {d.descricao || "Sem descrição"}
                  </p>
                </div>

                <div className="flex items-center gap-4">
                  <strong className="whitespace-nowrap text-sm text-blue-950">
                    {d.valor.toLocaleString("pt-BR", {
                      style: "currency",
                      currency: "BRL",
                    })}
                  </strong>

                  <button
                    type="button"
                    onClick={() => void excluir(d.id)}
                    className="text-xs font-semibold text-red-600"
                  >
                    Excluir
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
