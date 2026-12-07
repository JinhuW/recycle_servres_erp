WP-1 trackers/facebook/scripts/deploy.sh:366 driver patch only in Dockerfile.worker; deploy.sh/build-monitor-image.sh/compose build from vendored Dockerfile w/o patch -> 0.18.2 image unpatched; rsc fleet release recreates workers (logins). RS-683 medium
WP-2 FacebookAccountPool.tsx:247 Healthy chip vs Fleet healthy count drift (rows with no===null). RS-674 low
