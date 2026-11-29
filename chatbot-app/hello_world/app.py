import json

def lambda_handler(event, context):
    try:
        body = json.loads(event.get("body") or "{}")
    except json.JSONDecodeError:
        return {
            "statusCode": 400,
            "headers": {"Content-Type": "application/json"},
            "body": json.dumps({"message": "JSON inválido"})
        }

    nome = body.get("chat", "visitante")

    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(
            {"message": f"Olá, {nome}! Aqui é o assistente de IA. No que posso ser útil?"},
            ensure_ascii=False
        )
    }
