#!/bin/bash
# LocaGest · servidor do WhatsApp (WAHA Core, motor GOWS) na Oracle Cloud grátis.
# Cole este texto inteiro em "Cloud-init script" ao criar a VM (Ubuntu 24.04).
# ANTES, troque TROQUE_ESTA_CHAVE pela mesma chave que você colocar no Supabase (segredo WAHA_API_KEY).
CHAVE="TROQUE_ESTA_CHAVE"
WEBHOOK="https://wbnzwnxxinfkicumcwlm.supabase.co/functions/v1/whats"

exec > /var/log/locagest-whats.log 2>&1
if [ "$CHAVE" = "TROQUE_ESTA_CHAVE" ] || [ ${#CHAVE} -lt 20 ]; then echo "ERRO: troque a chave (mínimo 20 caracteres)"; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

# memória extra (a VM grátis tem 1 GB)
if [ ! -f /swapfile ]; then fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

apt-get update -y
apt-get install -y docker.io docker-compose-v2 curl iptables-persistent
systemctl enable --now docker

# abre as portas 80 e 443 no firewall da própria VM (a imagem da Oracle vem fechada)
iptables -C INPUT -p tcp --dport 80 -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p tcp --dport 80 -j ACCEPT
iptables -C INPUT -p tcp --dport 443 -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p tcp --dport 443 -j ACCEPT
netfilter-persistent save

IP=$(curl -s https://api.ipify.org || curl -s https://ifconfig.me)
DOMINIO="${IP//./-}.sslip.io"
if [ "$(uname -m)" = "aarch64" ]; then IMAGEM="devlikeapro/waha:gows-arm"; else IMAGEM="devlikeapro/waha:gows"; fi

mkdir -p /opt/waha/sessions && cd /opt/waha
umask 077
cat > .env <<EOV
WAHA_API_KEY=$CHAVE
WHATSAPP_HOOK_HMAC_KEY=$CHAVE
EOV
cat > Caddyfile <<EOC
$DOMINIO {
  reverse_proxy waha:3000
}
EOC
cat > docker-compose.yml <<EOY
services:
  waha:
    image: $IMAGEM
    restart: always
    env_file: .env
    environment:
      WHATSAPP_DEFAULT_ENGINE: GOWS
      WHATSAPP_RESTART_ALL_SESSIONS: "True"
      WAHA_DASHBOARD_ENABLED: "False"
      WHATSAPP_SWAGGER_ENABLED: "False"
      WAHA_PRINT_QR: "False"
      WHATSAPP_HOOK_URL: $WEBHOOK
      WHATSAPP_HOOK_EVENTS: message,session.status
      WHATSAPP_HOOK_RETRIES_POLICY: exponential
      WHATSAPP_HOOK_RETRIES_ATTEMPTS: "5"
    volumes:
      - ./sessions:/app/.sessions
  caddy:
    image: caddy:2
    restart: always
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./caddy-data:/data
EOY
docker compose up -d
echo "$DOMINIO" > /opt/waha/DOMINIO
echo "PRONTO: https://$DOMINIO"
