# Handoff: investigação de espaço em disco na instância AWS do Nodyx

> **Para a instância do Claude Code que ler isto:** esta conversa começou em outro computador (que não tem acesso à AWS). O objetivo é descobrir **o que está consumindo o disco** da instância e limpar com segurança. Siga a partir da seção **"Próximos passos"**. Produção fica em `/opt/nodyx`.
>
> Data do handoff: 27/11/2026.

---

## 1. Contexto: o que já foi descoberto

### De onde vem o número da página Admin → Backups
O código fica em `nodyx-core/src/services/backupService.ts`, na função `getStorageInfo()`, por volta da linha 772.

- **Usado**: soma do tamanho dos arquivos dentro de `BACKUP_DIR`. É a env `BACKUP_DIR`; se ela não estiver definida, é `./backups` no diretório de trabalho do nodyx-core.
- **Disponível**: espaço livre da **partição inteira** onde está o `BACKUP_DIR`, calculado com `statfs` (`bavail × bsize`). É o mesmo valor da coluna *Avail* do `df`. **Não é uma cota dos backups**: esse espaço é dividido com o SO, o Postgres, os logs etc.
- Serve como **termômetro aproximado** do disco do servidor. Mas só mede essa partição, não mostra inodes, CPU nem RAM, não guarda histórico e não avisa nada. Para monitorar de verdade, o recomendado é o CloudWatch Agent com um alarme em `disk_used_percent` acima de 80%.

### A instância
- **t4g.small**: 2 vCPU ARM (Graviton), 2 GB de RAM, sem disco próprio (EBS-only).
- **Volume EBS: 20 GB.**
- O livre era **11,33 GB**. Depois de baixar e apagar o único backup, ficou **11,39 GB**. Ou seja, **um backup pesa cerca de 60 MB**.
- Uso atual ≈ **8,3 GB** (~42%), num momento tranquilo.

### Sistema de backup do Nodyx
- O dump é feito com `pg_dump --format=custom --compress=9` e tudo é empacotado num `.tar.gz` (dump + uploads + manifest).
- **Não existe retenção automática.** A tabela `backup_settings.retention_count` (padrão 10, migration `077_backups.sql`) existe, mas **nenhum código usa essa coluna**: está marcada como "Phase 2". Os backups acumulam até alguém apagar à mão.
- Cada backup é **completo**, sem incremental nem deduplicação.
- Os snapshots `pre-restore` ficam protegidos por 24h e depois disso **não são apagados** automaticamente.
- Os backups ficam **no mesmo disco** que o servidor. Seria bom mandar uma cópia para fora (S3).

### Quanto já estava ocupado no dia 1 (estimativa a partir do `install.sh`)
O projeto começou em **21/09/2026**, então são 67 dias até 27/11.

| Item | Estimativa |
|---|---|
| Ubuntu 24.04 da AMI | ~2,0–2,5 GB |
| Pacotes apt (`build-essential`, `postgresql`, `redis-server`, `git`, `caddy`, `nodejs` 22…) | ~0,6 GB |
| Swapfile de **1 GB** (o `install.sh` cria 1 GB para RAM entre 1,5 e 3 GB, linha ~1823) | 1,0 GB |
| `/opt/nodyx` (código, git, `node_modules`, builds) | ~1,0–1,3 GB |
| Cache do npm | ~0,3–0,5 GB |
| Binários Rust, Postgres vazio, logs | ~0,1 GB |
| **Total no dia 1** | **~5 GB** |

- Crescimento: ~8,3 − 5 ≈ **3,3 GB em 67 dias, ou ~50 MB/dia**.
- Projeção nesse ritmo: o disco enche por volta de **junho de 2027**.
- As pastas de compilação das atualizações **são apagadas** no final (`install.sh:1288`), então não são elas que acumulam.

### Conclusão até aqui
Como um backup tem só ~60 MB, **os backups não explicam os ~3,3 GB que cresceram**. Os suspeitos:
1. **journald / `/var/log`**, sem limite configurado
2. **Logs do PM2** (`~/.pm2/logs`), que por padrão não fazem rotação
3. **Cache do apt** e **kernels antigos**
4. **Cache do npm** (do root e do usuário que roda o PM2)
5. **Postgres** (`/var/lib/postgresql`), se alguma tabela de eventos ou logs estiver grande
6. Uploads dos usuários (devem ser pequenos, já que o backup tem 60 MB)

---

## 2. Próximos passos (rodar na instância AWS)

### Passo 1: Medir (só leitura, seguro)

```bash
# Visão geral do disco e dos inodes
df -h /
df -i /
lsblk

# As 25 maiores pastas do disco raiz
sudo du -xh / --max-depth=3 2>/dev/null | sort -rh | head -25

# Suspeitos específicos
sudo du -sh /opt/nodyx/*/ /var/lib/postgresql /var/log /var/cache/apt /swapfile 2>/dev/null
sudo du -sh /root/.npm /home/*/.npm /root/.pm2/logs /home/*/.pm2/logs 2>/dev/null
sudo journalctl --disk-usage
ls /boot | grep vmlinuz          # kernels instalados

# Tamanho do banco e das maiores tabelas
sudo -u postgres psql -d nodyx -c "SELECT pg_size_pretty(pg_database_size('nodyx'));"
sudo -u postgres psql -d nodyx -c "SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 15;"

# Docker (só se estiver instalado)
docker system df 2>/dev/null
```

> **Claude:** analise a saída com o usuário **antes** de apagar qualquer coisa.

### Passo 2: Limpar (só depois de confirmar o culpado)

```bash
# journald: limitar a 200 MB agora
sudo journalctl --vacuum-size=200M

# apt: cache de pacotes e kernels antigos
sudo apt-get clean
sudo apt-get autoremove --purge -y

# PM2: zerar os logs (rode como o usuário dono do PM2) e instalar rotação
pm2 flush
pm2 install pm2-logrotate

# Cache do npm (rode para cada usuário que tem ~/.npm grande)
npm cache clean --force
```

Para o journald **não voltar a crescer**, edite `/etc/systemd/journald.conf`:

```ini
[Journal]
SystemMaxUse=200M
```

Depois rode `sudo systemctl restart systemd-journald`.

### Passo 3: Acompanhar a taxa real
Salve um ponto de medição hoje e outro daqui a ~7 dias:

```bash
date; df -B1 / | tail -1; sudo du -sb /opt/nodyx/nodyx-core/uploads /opt/nodyx/nodyx-core/backups /var/lib/postgresql /var/log 2>/dev/null
```

A diferença entre os dois mostra quanto cresce por dia e quem está crescendo.

---

## 3. Pendências e ideias (não feitas ainda)

- [ ] **Implementar a retenção de backups** usando `backup_settings.retention_count`: depois de cada backup novo, apagar os mais antigos que não estiverem protegidos. *Atenção:* `backupService.ts` é código do core. Confirme com o usuário se essa parte é dele ou do upstream antes de mexer (veja a memória sobre `scripts/ops/` ser território do upstream).
- [ ] Cópia dos backups para fora da instância (bucket S3).
- [ ] CloudWatch Agent com alarme de disco acima de 80%.
- [ ] Se o uso passar de ~80%, aumentar o EBS de 20 para 30 GB (gp3, ~US$0,80/mês a mais). Dá para fazer sem parar a instância: EC2 → Volumes → *Modify volume*, depois `sudo growpart /dev/nvme0n1 1` e `sudo resize2fs /dev/nvme0n1p1` (ext4) ou `sudo xfs_growfs /` (xfs). Confira os nomes dos dispositivos com `lsblk` antes.
- [ ] Segurança: no Security Group, o SSH (porta 22) deve ficar aberto só para o IP do usuário, não `0.0.0.0/0`.
