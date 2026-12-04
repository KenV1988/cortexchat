# Deployment notes

## Staging

The staging server runs on port 8443 behind nginx.

| Service | Port |
| --- | --- |
| api | 8443 |
| worker | 9100 |

## Rollback

1. Stop the worker.
2. Restore the previous release folder.

```bash
systemctl stop nordwind-worker
```
