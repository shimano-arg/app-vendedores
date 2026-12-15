"""Manda archivos por mail en vez de subirlos a GitHub (el repositorio es público).

Uso: python scripts/mandar_archivos.py "Asunto" ruta-o-patron [ruta-o-patron ...]
Env: GMAIL_APP_PASSWORD, MAIL_FROM, MAIL_TO (separados por coma).
Si no hay archivos avisa y termina bien: algunos procesos no siempre generan.
"""

import glob
import mimetypes
import os
import smtplib
import sys
from email.message import EmailMessage


def armar(asunto, rutas, de, para):
    msg = EmailMessage()
    msg['Subject'] = f'[APP VENDEDORES] {asunto}'
    msg['From'] = de
    msg['To'] = para
    msg.set_content(f'{asunto}. Archivos adjuntos: {len(rutas)}.')
    for ruta in rutas:
        tipo = mimetypes.guess_type(ruta)[0] or 'application/octet-stream'
        principal, sub = tipo.split('/', 1)
        with open(ruta, 'rb') as f:
            msg.add_attachment(
                f.read(), maintype=principal, subtype=sub, filename=os.path.basename(ruta)
            )
    return msg


def main(argv):
    asunto, patrones = argv[0], argv[1:]
    rutas = sorted({r for p in patrones for r in glob.glob(p) if os.path.isfile(r)})
    if not rutas:
        print('::warning::No hay archivos para mandar.')
        return
    de = os.environ['MAIL_FROM']
    msg = armar(asunto, rutas, de, os.environ['MAIL_TO'])
    with smtplib.SMTP_SSL('smtp.gmail.com', 465, timeout=60) as s:
        s.login(de, os.environ['GMAIL_APP_PASSWORD'])
        s.send_message(msg)
    print(f'{len(rutas)} archivo(s) enviados por mail.')


if __name__ == '__main__':
    main(sys.argv[1:])
