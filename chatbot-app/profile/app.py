import base64
import json
import os
import time
import uuid

import boto3

BUCKET = os.environ["BUCKET"]
TABLE = os.environ["TABLE"]

s3 = boto3.client("s3")
table = boto3.resource("dynamodb").Table(TABLE)

LIMITE_FOTO = 2 * 1024 * 1024  # 2 MB

HEADERS = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "https://alisson.feliz.web.ufersa.dev.br",
}


def resp(status, body):
    return {
        "statusCode": status,
        "headers": HEADERS,
        "body": json.dumps(body, default=str),
    }


def foto_url(key):
    """Gera um link temporário (1 hora) para exibir a foto do bucket privado."""
    if not key:
        return None
    return s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": BUCKET, "Key": key},
        ExpiresIn=3600,
    )


def lambda_handler(event, context):
    claims = event["requestContext"]["authorizer"]["claims"]
    user_id = claims["sub"]

    atual = table.get_item(Key={"userId": user_id}).get("Item", {})

    # GET /profile
    if event["httpMethod"] == "GET":
        atual["fotoUrl"] = foto_url(atual.get("fotoKey"))
        return resp(200, atual)

    # PUT /profile
    dados = json.loads(event.get("body") or "{}")
    foto_key = atual.get("fotoKey")

    if dados.get("fotoBase64"):
        tipo = dados.get("fotoTipo", "image/jpeg")
        if tipo not in ("image/jpeg", "image/png"):
            return resp(400, {"erro": "Use uma imagem JPEG ou PNG."})

        conteudo = base64.b64decode(dados["fotoBase64"])
        if len(conteudo) > LIMITE_FOTO:
            return resp(413, {"erro": "A foto deve ter no máximo 2 MB."})

        ext = "png" if tipo == "image/png" else "jpg"
        foto_key = f"profile/{user_id}/{uuid.uuid4().hex}.{ext}"
        s3.put_object(
            Bucket=BUCKET,
            Key=foto_key,
            Body=conteudo,
            ContentType=tipo,
        )

    item = {
        "userId": user_id,
        "nome": dados.get("nome") or claims.get("name", ""),
        "email": claims.get("email", ""),
        "telefone": dados.get("telefone", ""),
        "bio": dados.get("bio", ""),
        "fotoKey": foto_key,
        "atualizadoEm": int(time.time()),
    }
    table.put_item(Item=item)

    item["fotoUrl"] = foto_url(foto_key)
    return resp(200, item)
