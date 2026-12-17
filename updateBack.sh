#!/bin/bash

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Identifiants chargés depuis deploy.env (non suivi par git — voir deploy.env.example)
if [ -f "$SCRIPT_DIR/deploy.env" ]; then
  set -a
  source "$SCRIPT_DIR/deploy.env"
  set +a
fi

: "${MYSQL_HOST:?MYSQL_HOST manquant — copier deploy.env.example en deploy.env et le renseigner}"
: "${MYSQL_USER:?MYSQL_USER manquant — copier deploy.env.example en deploy.env et le renseigner}"
: "${MYSQL_PASSWORD:?MYSQL_PASSWORD manquant — copier deploy.env.example en deploy.env et le renseigner}"
: "${MYSQL_DATABASE:?MYSQL_DATABASE manquant — copier deploy.env.example en deploy.env et le renseigner}"
BACKEND_PORT="${BACKEND_PORT:-7780}"
APP_NAME="${APP_NAME:-GarageDesk}"
# Envoi des rappels de RDV. Défaut 0, variable absente comprise : il faut
# déclarer explicitement l'instance qui envoie, avec SCHEDULER_ENABLED=1 dans
# deploy.env. Un oubli suspend les rappels ; l'oubli inverse enverrait un second
# SMS à chaque client.
SCHEDULER_ENABLED="${SCHEDULER_ENABLED:-0}"

cd "$SCRIPT_DIR/backEnd"

# Identifiant de l'image en service, relevé avant reconstruction : c'est lui
# qu'on retirera à la fin. Un `docker image prune` généraliste supprimerait
# aussi les images sans tag des autres projets de la machine.
OLD_IMAGE="$(sudo docker images -q gd-api 2>/dev/null | head -1)"

# Construction AVANT de toucher au conteneur en service : un build qui échoue
# laisse l'ancienne version en ligne. L'ordre inverse (stop / rm / rmi puis
# build) laissait l'API arrêtée ET l'image supprimée en cas d'échec.
if ! sudo docker build -t gd-api .; then
  echo "updateBack : build échoué — le conteneur en service n'a pas été touché." >&2
  exit 1
fi

# Le conteneur tourne encore sur l'ancienne image, qui vient de perdre son tag
# au profit de la nouvelle : on l'arrête et on le retire maintenant seulement.
sudo docker stop gd-backend 2>/dev/null
sudo docker rm gd-backend 2>/dev/null

# Les journaux sont montés sur l'hôte : sans volume, ils vivent dans le conteneur et
# le `docker rm` ci-dessus les emporte à chaque déploiement. Or la page
# Administration → Journaux les donne à lire, et un historique qui repart de zéro à
# chaque mise à jour ne sert à rien. Les notifications et la synchronisation, elles,
# sont en base et ne dépendent pas de ce montage.
LOGS_HOST_DIR="${LOGS_HOST_DIR:-$SCRIPT_DIR/logs}"
mkdir -p "$LOGS_HOST_DIR"

# L'heure de l'hôte est partagée en lecture seule : sans ce montage, le conteneur
# vit en UTC.
#
# Ce que cela corrige vraiment : `scheduler._reminder_job` compare `datetime.now()`
# — naive, donc l'heure LOCALE DU CONTENEUR — à l'heure configurée pour les rappels
# (« 19:00 »). En UTC, les rappels partaient avec deux heures de retard en été, une
# en hiver, sans que rien ne le signale.
#
# Ce que cela ne corrige PAS, contrairement à ce qu'on pourrait croire : les dates
# écrites dans les messages de notification étaient déjà justes. `_utc_to_local`
# emploie un fuseau explicite (`ZoneInfo(settings.displayTimezone)`, repli
# Europe/Paris) et ne dépend pas du fuseau du conteneur. Et le journal de fichier
# reste en UTC, `log_service._now_iso` l'imposant explicitement.
# `--restart unless-stopped` : le conteneur repart seul après un redémarrage de la
# machine ou du service Docker, et après un plantage. Il ne repart PAS s'il a
# été arrêté à la main (`docker stop`) : un arrêt voulu reste un arrêt.
sudo docker run -d -p "${BACKEND_PORT}:80" \
  --restart unless-stopped \
  -v "$LOGS_HOST_DIR:/app/logs" \
  -v /etc/localtime:/etc/localtime:ro \
  -e MYSQL_HOST="$MYSQL_HOST" \
  -e MYSQL_USER="$MYSQL_USER" \
  -e MYSQL_PASSWORD="$MYSQL_PASSWORD" \
  -e MYSQL_DATABASE="$MYSQL_DATABASE" \
  -e APP_NAME="$APP_NAME" \
  -e SCHEDULER_ENABLED="$SCHEDULER_ENABLED" \
  --name gd-backend \
  gd-api

# L'ancienne image a perdu son tag au profit de la nouvelle et n'a plus de
# conteneur : sans ce retrait, un exemplaire s'accumulerait à chaque
# déploiement. Après le `docker rm` ci-dessus, sinon elle compte comme utilisée.
# Le test d'égalité couvre le cas où le build n'a rien changé (cache) : l'image
# est alors la même, il ne faut surtout pas la supprimer.
NEW_IMAGE="$(sudo docker images -q gd-api 2>/dev/null | head -1)"
if [ -n "$OLD_IMAGE" ] && [ "$OLD_IMAGE" != "$NEW_IMAGE" ]; then
  sudo docker rmi "$OLD_IMAGE" 2>/dev/null
fi

cd ..
