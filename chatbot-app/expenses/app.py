import json
import os
import time
import uuid
from decimal import Decimal, InvalidOperation

import boto3
from boto3.dynamodb.conditions import Key

TABLE = os.environ["TABLE"]
table = boto3.resource("dynamodb").Table(TABLE)

ALLOWED_CATEGORIES = {
    "Água", "Energia", "Internet", "Telefone",
    "Gás", "Condomínio", "Outros",
}

# Item especial da tabela: guarda as metas do usuário (uma linha por usuário).
# Todo expenseId que começa com este prefixo NÃO é uma despesa.
GOALS_SORT_KEY = "META#goals"
RESERVED_PREFIX = "META#"

HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
}


def _json_default(value):
    if isinstance(value, Decimal):
        return float(value)
    raise TypeError(f"Tipo não serializável: {type(value).__name__}")


def response(status, body):
    return {
        "statusCode": status,
        "headers": HEADERS,
        "body": json.dumps(body, ensure_ascii=False, default=_json_default),
    }


def _is_goals_route(event):
    resource = event.get("resource") or event.get("path") or ""
    return resource.rstrip("/").endswith("/goals")


def handle_goals(event, user_id, method):
    """GET /goals e PUT /goals: o item META#goals do usuário."""
    if method == "GET":
        found = table.get_item(
            Key={"userId": user_id, "expenseId": GOALS_SORT_KEY}
        ).get("Item") or {}
        return response(200, {"metas": found.get("metas", {})})

    if method == "PUT":
        try:
            data = json.loads(event.get("body") or "{}", parse_float=Decimal)
        except json.JSONDecodeError:
            return response(400, {"erro": "Corpo JSON inválido."})

        metas_in = data.get("metas")
        if not isinstance(metas_in, dict):
            return response(400, {"erro": "Informe o objeto 'metas'."})

        metas = {}
        for categoria, valor in metas_in.items():
            if categoria not in ALLOWED_CATEGORIES:
                return response(400, {"erro": f"Categoria inválida: {categoria}."})
            try:
                numero = Decimal(str(valor))
            except (InvalidOperation, ValueError):
                return response(400, {"erro": f"Valor inválido para {categoria}."})
            if not numero.is_finite() or numero <= 0:
                return response(400, {"erro": f"A meta de {categoria} deve ser maior que zero."})
            metas[categoria] = numero

        table.put_item(Item={
            "userId": user_id,
            "expenseId": GOALS_SORT_KEY,
            "metas": metas,
            "atualizadoEm": int(time.time()),
        })
        return response(200, {"metas": metas})

    return response(405, {"erro": "Método não permitido."})


def lambda_handler(event, context):
    # O Cognito Authorizer valida o JWT antes de a Lambda ser executada.
    claims = (
        event.get("requestContext", {})
        .get("authorizer", {})
        .get("claims", {})
    )
    user_id = claims.get("sub")
    if not user_id:
        return response(401, {"erro": "Usuário não autenticado."})

    method = event.get("httpMethod", "").upper()

    if _is_goals_route(event):
        return handle_goals(event, user_id, method)

    if method == "GET":
        result = table.query(
            KeyConditionExpression=Key("userId").eq(user_id)
        )
        items = result.get("Items", [])
        while "LastEvaluatedKey" in result:
            result = table.query(
                KeyConditionExpression=Key("userId").eq(user_id),
                ExclusiveStartKey=result["LastEvaluatedKey"],
            )
            items.extend(result.get("Items", []))
        # O item META#goals fica na mesma partição, mas não é despesa.
        items = [
            item for item in items
            if not str(item.get("expenseId", "")).startswith(RESERVED_PREFIX)
        ]
        items.sort(key=lambda item: item.get("criadoEm", 0), reverse=True)
        return response(200, {"despesas": items})

    if method == "POST":
        try:
            data = json.loads(event.get("body") or "{}")
        except json.JSONDecodeError:
            return response(400, {"erro": "Corpo JSON inválido."})

        categoria = str(data.get("categoria", "")).strip()
        descricao = str(data.get("descricao", "")).strip()
        periodo = str(data.get("periodo", "")).strip()

        if categoria not in ALLOWED_CATEGORIES:
            return response(400, {"erro": "Categoria inválida."})
        if not periodo or len(periodo) != 7 or periodo[4] != "-":
            return response(400, {"erro": "Período deve estar no formato AAAA-MM."})
        try:
            valor = Decimal(str(data.get("valor", "")))
        except (InvalidOperation, ValueError):
            return response(400, {"erro": "Valor inválido."})
        if not valor.is_finite() or valor <= 0:
            return response(400, {"erro": "O valor deve ser maior que zero."})

        item = {
            "userId": user_id,
            "expenseId": str(uuid.uuid4()),
            "categoria": categoria,
            "descricao": descricao,
            "valor": valor,
            "periodo": periodo,
            "criadoEm": int(time.time()),
        }
        table.put_item(Item=item)
        return response(201, {
            "despesa": {
                **item,
                "id": item["expenseId"],
                "valor": float(item["valor"]),
            }
        })

    if method == "DELETE":
        path_params = event.get("pathParameters") or {}
        expense_id = path_params.get("id")
        if not expense_id:
            return response(400, {"erro": "Identificador da despesa não informado."})
        if expense_id.startswith(RESERVED_PREFIX):
            # Impede apagar o item de metas pela rota de despesas.
            return response(404, {"erro": "Despesa não encontrada."})

        # A chave composta garante que só seja excluída despesa pertencente ao usuário.
        result = table.delete_item(
            Key={"userId": user_id, "expenseId": expense_id},
            ReturnValues="ALL_OLD",
        )
        if "Attributes" not in result:
            return response(404, {"erro": "Despesa não encontrada."})
        return response(200, {"mensagem": "Despesa excluída com sucesso."})

    return response(405, {"erro": "Método não permitido."})