# Handoff: investigação de espaço em disco na instância AWS do Nodyx

> **Status (28/11/2026): diagnóstico CONCLUÍDO. O disco está saudável, sem vazamento e sem urgência.** A seção 1 tem o resultado medido na instância. A seção 2 tem a limpeza opcional e o que foi feito. A seção 3 tem as pendências.
>
> Produção fica em `/opt/nodyx`. Acesso: `ssh trik`.

---

## 1. Resultado do diagnóstico (medido em 28/11/2026)

### A instância
- **t4g.small**: 2 vCPU ARM (Graviton), 2 GB de RAM, EBS-only.
- **Volume EBS: 20 GB** (partição raiz de 19 GB).
- **`df -h /`: 7,0 GB usados, 12 GB livres (38%).** Inodes em 9%.

### Onde estão os 7,0 GB

| Item | Tamanho | Observação |
|---|---|---|
| `/swapfile` | **2,1 GB** | Fixo. Maior item individual. |
| `/usr` | 2,8 GB | Sistema, pacotes, headers de kernel. Fixo. |
| `/opt/nodyx` | 881 MB | Código, `node_modules` e builds (frontend 401 MB, core 366 MB). |
| `/var` | 903 MB | snapd 363 MB, apt 160 MB (cache 108 MB), Postgres 83 MB, logs 91 MB. |
| `/root/.npm` | 252 MB | Cache do npm. |

### Suspeitos descartados
- **Postgres:** o banco inteiro tem **27 MB**. A maior tabela (`posts`) tem 5 MB.
- **journald:** 75 MB, pouco.
- **Logs do PM2:** 4 KB (o PM2 provavelmente roda por outro usuário ou não é usado).
- **Backups:** cerca de 60 MB cada, não aparecem entre os maiores itens.
- **Inodes:** 9%, sem problema.

### Correção das estimativas do handoff original
- O swapfile tem **2,1 GB**, não 1 GB. O ponto de partida do dia 1 era maior que os ~5 GB estimados.
- Por isso a previsão de "~50 MB/dia, disco cheio em junho de 2027" **não vale**. Não há evidência de crescimento relevante. A taxa real só será conhecida medindo de novo (Passo 3 abaixo).
- Os "8,3 GB usados" da página Admin → Backups eram superestimados. O número de lá é tamanho menos disponível, e isso inclui o espaço reservado do ext4. O `df` diz 7,0 GB.

### De onde vem o número da página Admin → Backups
Código em `nodyx-core/src/services/backupService.ts`, função `getStorageInfo()` (~linha 772).
- **Usado:** soma dos arquivos em `BACKUP_DIR` (env `BACKUP_DIR`, ou `./backups` no diretório do nodyx-core).
- **Disponível:** espaço livre da **partição inteira** (`statfs`, `bavail × bsize`, igual à coluna *Avail* do `df`). Não é uma cota dos backups.
- Só mede essa partição, não mostra inodes, CPU nem RAM, não guarda histórico e não avisa nada.

### Sistema de backup do Nodyx
- `pg_dump --format=custom --compress=9` empacotado num `.tar.gz` (dump + uploads + manifest). Cada backup é completo, sem incremental.
- **Não existe retenção automática.** A coluna `backup_settings.retention_count` (padrão 10, migration `077_backups.sql`) existe, mas nenhum código a usa ("Phase 2").
- Os snapshots `pre-restore` ficam protegidos por 24h e depois **não são apagados** automaticamente.
- Os backups ficam **no mesmo disco** que o servidor.

---

## 2. Limpeza e manutenção

### Kernel e reboot (feito em 28/11/2026)
- O kernel em uso era o `7.0.0-1006-aws`, com o `1018` já instalado e esperando reboot.
- **A instância foi reiniciada e o site foi conferido: tudo no ar.**
- Depois do reboot, o `sudo apt-get autoremove --purge -y` removeu o kernel 1006 antigo e os headers (~140 MB). **Confirmado pelo usuário em 28/11/2026.**
- Nunca remova o kernel em uso: confira com `uname -r` antes.

### Limpeza opcional (rendimento total ~500 a 600 MB, nada urgente)
```bash
sudo apt-get clean                    # ~108 MB
sudo apt-get autoremove --purge -y    # kernel antigo (já feito em 28/11/2026)
npm cache clean --force               # ~252 MB, como root
```

### Limitar o journald (barato, evita surpresa no futuro)
Em `/etc/systemd/journald.conf`:
```ini
[Journal]
SystemMaxUse=200M
```
Depois: `sudo systemctl restart systemd-journald`.

### Como conferir se o site está no ar
```bash
# do PC (PowerShell)
curl.exe -sI https://trik.rpg-institutokairos.org | Select-Object -First 1

# na instância
uname -r
systemctl is-active postgresql redis-server caddy
curl -s -o /dev/null -w "core: %{http_code}\n" http://localhost:3000/
curl -s -o /dev/null -w "frontend: %{http_code}\n" http://localhost:4173/
```

### Passo 3: Acompanhar a taxa real de crescimento
Rode uma vez e repita daqui a ~7 dias. A diferença mostra quanto cresce por dia e quem cresce:
```bash
date; df -B1 / | tail -1; sudo du -sb /opt/nodyx/nodyx-core/uploads /opt/nodyx/nodyx-core/backups /var/lib/postgresql /var/log 2>/dev/null
```

---

## 3. Pendências e ideias (não feitas ainda)

- [ ] **Medir a taxa real:** rodar o Passo 3 duas vezes, com ~7 dias de intervalo.
- [ ] **Limitar o journald** a 200 MB (config acima).
- [ ] **Alarme de disco:** CloudWatch Agent com alarme em `disk_used_percent` acima de 80%. É mais útil que qualquer limpeza agora.
- [ ] **Retenção de backups:** usar `backup_settings.retention_count`, apagando os mais antigos não protegidos depois de cada backup novo. Não é urgente (~60 MB por backup). *Atenção:* `backupService.ts` é código do core. Confirmar se essa parte é do usuário ou do upstream antes de mexer.
- [ ] **Cópia dos backups para fora** da instância (bucket S3).
- [ ] **Segurança:** no Security Group, o SSH (porta 22) deve ficar aberto só para o IP do usuário, não `0.0.0.0/0`.
- [ ] **Aumentar o EBS** de 20 para 30 GB (gp3, ~US$0,80/mês a mais) **só se** o uso passar de ~80%. Descartado por enquanto, com 62% livre. Dá para fazer sem parar a instância: EC2 → Volumes → *Modify volume*, depois `sudo growpart /dev/nvme0n1 1` e `sudo resize2fs /dev/nvme0n1p1` (ext4) ou `sudo xfs_growfs /` (xfs). Confira os nomes com `lsblk` antes.
