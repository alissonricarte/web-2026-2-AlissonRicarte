import { useEffect, useState } from "react";

export const MESES = [
    "Janeiro",
    "Fevereiro",
    "Março",
    "Abril",
    "Maio",
    "Junho",
    "Julho",
    "Agosto",
    "Setembro",
    "Outubro",
    "Novembro",
    "Dezembro",
];

/** "2026-04" -> "Abril de 2026" */
export function nomePeriodo(periodo: string): string {
    const [ano, mes] = periodo.split("-");
    const nome = MESES[Number(mes) - 1];
    return nome && ano ? `${nome} de ${ano}` : periodo;
}

interface Props {
    /** Valor no formato "AAAA-MM" (ou vazio). */
    value: string;
    /** Recebe "AAAA-MM" quando mês e ano estão escolhidos, ou "" enquanto falta um deles. */
    onChange: (valor: string) => void;
    className?: string;
}

/**
 * Seletor de mês/ano sempre em português.
 * O <input type="month"> nativo usa o idioma do navegador/sistema,
 * então não dá pra forçar português nele; por isso usamos dois selects.
 */
export default function SeletorMes({ value, onChange, className = "" }: Props) {
    // Os selects definem a própria largura, então tiramos o w-full que vier de fora.
    const estilo = className.replace(/\bw-full\b/, "").trim();
    const [ano, setAno] = useState(value ? value.split("-")[0] : "");
    const [mes, setMes] = useState(value ? value.split("-")[1] : "");

    // Mantém sincronizado quando o pai troca o valor (ex.: limpar o formulário).
    useEffect(() => {
        if (value) {
            const [a, m] = value.split("-");
            setAno(a);
            setMes(m);
        } else {
            setAno("");
            setMes("");
        }
    }, [value]);

    const anoAtual = new Date().getFullYear();
    const anos: number[] = [];
    for (let a = anoAtual + 1; a >= anoAtual - 5; a--) anos.push(a);
    if (ano && !anos.includes(Number(ano))) anos.push(Number(ano));
    anos.sort((x, y) => y - x);

    function atualizar(novoAno: string, novoMes: string) {
        setAno(novoAno);
        setMes(novoMes);
        onChange(novoAno && novoMes ? `${novoAno}-${novoMes}` : "");
    }

    return (
        <div className="flex gap-3">
            <select
                aria-label="Mês"
                value={mes}
                onChange={(e) => atualizar(ano, e.target.value)}
                className={`min-w-0 flex-1 ${estilo}`}
            >
                <option value="">Mês</option>
                {MESES.map((nome, i) => (
                    <option key={nome} value={String(i + 1).padStart(2, "0")}>
                        {nome}
                    </option>
                ))}
            </select>

            <select
                aria-label="Ano"
                value={ano}
                onChange={(e) => atualizar(e.target.value, mes)}
                className={`w-32 shrink-0 ${estilo}`}
            >
                <option value="">Ano</option>
                {anos.map((a) => (
                    <option key={a} value={String(a)}>
                        {a}
                    </option>
                ))}
            </select>
        </div>
    );
}