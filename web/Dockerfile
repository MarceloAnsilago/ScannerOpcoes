# Serve o site ja gerado por "npm run build". Nenhuma credencial entra na imagem.
FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY dist /srv
