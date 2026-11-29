
    return (
        f"Data: {resultado['data']}\n"
        f"Dia da semana: {resultado['dia_da_semana']}\n"
        f"Hora: {resultado['hora']}\n"
        f"Fuso horário: {resultado['fuso']}\n"
        f"Fonte: {resultado['fonte']}"
    )


def _permanente(exc: Exception) -> bool:
    texto = repr(exc).lower()
    return any(termo in texto for termo in PERMANENTES)


# -----------------------------------------------------------------------------
# Modelo de IA
# -----------------------------------------------------------------------------

def build_model():
    """Cria o modelo Gemini (padrão) ou Amazon Bedrock."""
    provider = os.environ.get("MODEL_PROVIDER", "gemini").lower()

    if provider == "gemini":
        from strands.models.gemini import GeminiModel

        class GeminiResiliente(GeminiModel):
            """Repete tentativas quando o Gemini falha antes de gerar conteúdo."""

            async def stream(self, *args, **kwargs):
                ultimo_erro = None

                for tentativa in range(1, 5):
                    restante = PRAZO["fim"] - time.monotonic()
                    if restante < 3:
                        break

                    print(
                        f"Gemini tentativa {tentativa} "
                        f"(restam {restante:.1f}s)"
                    )
                    confirmou_conteudo = False
                    eventos_pendentes = []

                    try:
                        gerador = super().stream(*args, **kwargs)

                        while True:
                            restante = PRAZO["fim"] - time.monotonic()
                            if restante <= 0:
                                raise asyncio.TimeoutError(
                                    "prazo total de processamento esgotado"
                                )

                            espera = min(
                                20 if confirmou_conteudo else TEMPO_PRIMEIRA_RESPOSTA_S,
                                restante,
                            )

                            try:
                                evento = await asyncio.wait_for(
                                    gerador.__anext__(),
                                    timeout=espera,
                                )
                            except StopAsyncIteration:
                                for evento_pendente in eventos_pendentes:
                                    yield evento_pendente
                                return

                            if not confirmou_conteudo and "messageStart" in evento:
                                eventos_pendentes.append(evento)
                                continue

                            if not confirmou_conteudo:
                                confirmou_conteudo = True
                                for evento_pendente in eventos_pendentes:
                                    yield evento_pendente
                                eventos_pendentes = []

                            yield evento

                    except Exception as exc:  # noqa: BLE001
                        if confirmou_conteudo or _permanente(exc):
                            raise

                        ultimo_erro = exc
                        print(
                            f"Gemini instável (tentativa {tentativa}): {exc!r}"
                        )
                        await asyncio.sleep(0.5 * tentativa)

                raise RuntimeError(
                    f"Gemini indisponível após tentativas: {ultimo_erro!r}"
                )

        return GeminiResiliente(
            client_args={
                "api_key": os.environ["GEMINI_API_KEY"],
                "http_options": {"timeout": 30000},
            },
            model_id=os.environ.get("MODEL_ID", "gemini-3.1-flash-lite"),
        )

    if provider == "bedrock":
        from strands.models import BedrockModel

        return BedrockModel(
            model_id=os.environ.get("MODEL_ID", "us.amazon.nova-lite-v1:0"),
            region_name=REGION,
        )

    raise ValueError(
        "MODEL_PROVIDER inválido. Utilize 'gemini' ou 'bedrock'."
    )


# -----------------------------------------------------------------------------
# Construção do agente e memória persistente
# -----------------------------------------------------------------------------

def build_agent(session_id: str) -> Agent:
    """Cria o agente associado à sessão persistente do usuário."""
    session_manager = S3SessionManager(
        session_id=session_id,
        bucket=SESSION_BUCKET,
        prefix=SESSION_PREFIX,
        region_name=REGION,
    )

    return Agent(
        model=build_model(),
        system_prompt=SYSTEM_BASE,
        tools=[consultar_hora_brasil],
        session_manager=session_manager,
        conversation_manager=SlidingWindowConversationManager(
            window_size=20
        ),
        callback_handler=None,
    )


# -----------------------------------------------------------------------------
# Respostas HTTP e identificação do usuário
# -----------------------------------------------------------------------------

def _resp(status: int, body: dict) -> dict:
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Content-Type,Authorization",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        },
        "body": json.dumps(body, ensure_ascii=False),
    }


def _session_id(event: dict, extra: dict) -> str | None:
    """Usa o sub validado pelo Cognito; fallback apenas para testes locais."""
