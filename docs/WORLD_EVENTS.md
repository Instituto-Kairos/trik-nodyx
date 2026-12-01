# Eventos de Mundo Aleatórios (world-generate-events)

> Status: **escopo em definição** — nada implementado ainda.
> Última revisão: 2026-12-01.

Sistema que gera eventos envolvendo NPCs (não os personagens dos jogadores), publica esses eventos em tópicos do fórum e **lembra** de tudo o que aconteceu, para que o mundo evolua com o tempo.

---

## 1. Decisões tomadas

### 1.1 Conteúdo vs. estado

| Tipo | O que é | Onde vive |
|---|---|---|
| **Conteúdo** | Fichas de NPC, fichas de local, modelos de evento | Banco, enviado/editado como `.json` pelo admin |
| **Estado** | Relações, marcos, disponibilidade, status de relacionamento | Banco (tabelas de estado) |
| **Memória** | Cada rolagem e ocorrência de evento | Banco (log) |

- A ficha `.json` de um NPC é o **estado inicial**. Os eventos **nunca escrevem de volta no JSON**; alteram apenas o estado no banco.
- O motor calcula sempre com **ficha + estado atual**.

### 1.2 Sem deploy para conteúdo novo

- O banco é a fonte da verdade. O `.json` é formato de **entrada e saída**.
- Eventos, NPCs e locais são criados/editados pelo **painel admin** (upload ou editor), sem reiniciar o servidor.
- Todo envio é **validado por schema** antes de entrar; JSON inválido é recusado com a mensagem do erro.
- Toda edição gera **nova versão**; versões antigas são mantidas. Ocorrências apontam para a versão exata que aconteceu.
- Itens podem ser **ativados/desativados** sem serem apagados.
- **Exportação** de tudo em `.zip` de `.json` (backup / edição em lote).

### 1.3 Como a chance é calculada

O evento **não** define a própria chance. Ele declara raridade e quais fatores importam; o sistema calcula.

```
chance = peso_da_raridade × produto(fatores dos participantes)
```

- **Fatores** são funções no código, reutilizáveis por todos os eventos. Cada uma olha fichas + estado e devolve um multiplicador. Exemplos:
  - `friendship` — amizade atual entre os participantes
  - `romantic-compatibility` — preferências, gênero, traços, disponibilidade
  - `shared-activities` — sobreposição de `favorite-activities`
  - `conflict` — atividade favorita de um no `dislike` do outro
  - `same-pantheon` — mesmo panteão
- Fórmula centralizada: ajustar um fator afeta todos os eventos de uma vez.

### 1.4 Fluxo da rolagem (opção B — personagem primeiro)

```
1. Sorteia um NPC        → ponderado (ex.: mais tempo sem evento = mais chance)
2. Sorteia o local       → ponderado pela afinidade NPC × atividades do local
3. Sorteia os demais     → NPCs ponderados pela afinidade com o mesmo local
4. Filtra eventos        → requisitos, local, cooldown, cadeias
5. Calcula as chances    → raridade × fatores
6. Rola                  → escolhe um evento (ou nenhum)
7. Registra e aplica     → salva ocorrência, aplica efeitos, publica no fórum
```

Afinidade com local:

```
afinidade(npc, local) = Σ gosto_do_npc[atividade] × peso_do_local[atividade]
                        (atividades em dislike contam negativo; nunca zera a chance totalmente)
```

Motivo da escolha: com muitos NPCs, o risco maior é personagem esquecido. Pode-se adicionar um pequeno peso de "tempo sem evento" também nos locais.

### 1.5 Publicação

- Eventos são postados em **tópicos do fórum ativados para receber eventos**.

### 1.6 Painel admin

- **Listas** de eventos, NPCs e locais (raridade, versão, status, nº de ocorrências, última vez).
- **Detalhe de item**: JSON atual (ver, editar, baixar), histórico de versões com comparação e restauração, ocorrências.
- **Ficha de NPC**: JSON escrito lado a lado com o estado atual do banco.
- **Log geral** com filtros (evento, NPC, local, tópico, raridade, período), incluindo rolagens em que **nada aconteceu** (para calibrar pesos).
- **Detalhe de ocorrência**: texto publicado + link do post, por que aconteceu (sorteios, afinidade, valor de cada fator, número rolado vs. chance), o que mudou (ex.: `amizade Lyra↔Kael: 30 → 40`), cadeia anterior/seguinte.
- Futuro: **reverter** ocorrência (desfaz efeitos e remove o post) e **rolar agora** (teste manual).

---

## 2. Em aberto

- [ ] Raridades e pesos (ex.: `comum 60 / incomum 25 / raro 10 / lendario 1`) — fixos ou ajustáveis no admin?
- [ ] Existe resultado "nada acontece"? (sugestão: sim, com peso próprio)
- [ ] O que dispara a rolagem: ciclo automático, botão no admin, ações de jogadores?
- [ ] Tempo do mundo: tempo real ou calendário próprio? (afeta `date`, `cooldown`, idade)
- [ ] Tópico por local ou tópico geral?
- [ ] Publicação direta ou fila de aprovação?
- [ ] Clima: fator de chance ou só ambientação do texto?
- [ ] Escalas numéricas: `friendship`/`love` (0–100? −100–100?); `percent` das preferências soma 100 ou é independente?

---

## 3. Orientações para construir os `.json`

### 3.1 Regras gerais

1. **Todo item tem `id` estável**, em `snake_case`, sem acento (ex.: `npc_lyra`, `estufa`, `encontro_na_taverna`). O `id` **nunca muda** — o log e as relações apontam para ele. Renomear = mudar só o `name`.
2. **Um padrão de nomes de campo**: `kebab-case` (ex.: `favorite-activities`). Não misturar com `camelCase`.
3. **Booleanos são `true`/`false`**, nunca `"true"`/`""`. Números são números, nunca strings.
4. **Valores de listas fechadas** (arquétipo, panteão, função, traços, atividades, raridade, fatores, locais) devem existir no vocabulário do sistema. Um erro de digitação faria o evento nunca disparar — a validação recusa valores desconhecidos.
5. **Referências usam `id`**, nunca nome.
6. **Não escreva estado mutável na ficha** além do estado inicial. Relações iniciais podem existir; o resto o mundo gera.
7. **Sem código no JSON.** Condições usam apenas os operadores suportados (`eq`, `neq`, `gte`, `lte`, `in`, …).

### 3.2 Ficha de NPC

```json
{
  "id": "npc_lyra",
  "name": "Lyra",
  "age": 27,
  "pronouns": {
    "article": "a",
    "personal": "ela",
    "possessive": "dela",
    "suffix": "a"
  },
  "sexuality": "bissexual",
  "is-polyamorous": false,
  "is-romantic-available": true,
  "is-sexual-available": true,
  "romantic-preferences": {
    "boys":       { "percent": 50, "personality-traits": ["gentil", "curioso"] },
    "girls":      { "percent": 50, "personality-traits": ["ousado"] },
    "non-binary": { "percent": 0,  "personality-traits": [] }
  },
  "sexual-preferences": {
    "boys":       { "percent": 40, "personality-traits": ["confiante"] },
    "girls":      { "percent": 60, "personality-traits": ["misterioso"] },
    "non-binary": { "percent": 0,  "personality-traits": [] }
  },
  "pantheon": "panteao_exemplo",
  "archetype": "bardo",
  "function": {
    "first": "musica",
    "second": "comercio",
    "third": null
  },
  "initial-relationships": {
    "npc_kael": { "friendship": 30, "love": 0, "milestones": ["se_conheceram"] }
  },
  "favorite-activities": { "musica": 90, "jardinagem": 40 },
  "dislike-activities":  { "combate": 70 },
  "personality": ["gentil", "curioso", "impulsivo"]
}
```

Notas:
- `is-single` **não existe**: é derivado das relações (há namoro ativo → não é solteiro).
- `relationships` virou `initial-relationships`, com chave = `id` do outro NPC. Relações atuais ficam no banco.
- Atividades são **pesos de 0 a 100** (intensidade do gosto/desgosto).
- `percent` das preferências: escala ainda em aberto (ver seção 2).

### 3.3 Ficha de local

```json
{
  "id": "estufa",
  "name": "Estufa",
  "activities": { "jardinagem": 100, "alquimia": 50, "leitura": 30 },
  "forum-topic": null
}
```

- `activities` define a afinidade: NPC que gosta de jardinagem tem muito mais chance de cair na estufa.
- `forum-topic`: depende da decisão "tópico por local vs. geral".

### 3.4 Modelo de evento

```json
{
  "id": "encontro_na_taverna",
  "name": "Encontro na taverna",
  "rarity": "comum",
  "participants": 2,
  "factors": ["friendship", "shared-activities", "same-pantheon"],
  "requires": {
    "local": ["taverna"],
    "weather": ["chuva", "neblina"],
    "after-event": []
  },
  "memory": {
    "cooldown-days": 7,
    "once-per-group": false,
    "chains-to": ["briga_na_taverna"]
  },
  "effects": [
    { "target": "relationship", "between": ["a", "b"], "field": "friendship", "add": 10 }
  ],
  "text": "{a.name} e {b.name} dividem uma mesa enquanto a {weather} cai lá fora. {a.pronouns.personal} puxa conversa sobre {a.function.first}..."
}
```

Notas:
- **Não declare chance numérica.** Só `rarity` + `factors`; o sistema calcula.
- **Não cite NPCs fixos** em geral: os participantes (`a`, `b`, …) são sorteados. Para um evento de um NPC específico, use `requires` para fixar o `id`.
- `requires` são condições **duras** (filtram); `factors` são **pesos** (aumentam/diminuem a chance).
- `version` **não** vai no arquivo: o sistema versiona ao salvar.
- **Placeholders** no texto: `{a.name}`, `{a.pronouns.personal}`, `{a.pronouns.possessive}`, `{local.name}`, `{weather}`… Use os pronomes da ficha em vez de escrever gênero fixo no texto.
- Teste o texto com NPCs de pronomes diferentes antes de ativar.

### 3.5 Ocorrência (gerada pelo sistema — não se escreve à mão)

Referência do que fica no log:

```json
{
  "event-id": "encontro_na_taverna",
  "event-version": 3,
  "date": "2026-12-01T14:02:00Z",
  "local": "taverna",
  "weather": "chuva",
  "participants": { "a": "npc_lyra", "b": "npc_kael" },
  "selection": { "a-weight": 1.8, "local-affinity": 0.72 },
  "factors": { "friendship": 1.3, "shared-activities": 1.1, "same-pantheon": 1.0 },
  "chance": 0.27,
  "roll": 0.19,
  "effects-applied": [
    { "relationship": ["npc_lyra", "npc_kael"], "field": "friendship", "from": 30, "to": 40 }
  ],
  "text": "Lyra e Kael dividem uma mesa...",
  "forum-post": "link-do-post",
  "chained-from": null
}
```

### 3.6 Checklist antes de enviar

- [ ] `id` único, em `snake_case`, e que não vai mudar
- [ ] Todos os valores de listas fechadas existem no vocabulário
- [ ] Booleanos e números com o tipo certo
- [ ] Referências a NPCs/locais/eventos usam `id` e existem
- [ ] Evento: tem `rarity`, `participants`, `factors`, `text`; não tem chance numérica
- [ ] Texto usa placeholders de pronome e foi lido com pronomes diferentes
- [ ] Cadeias (`chains-to`, `after-event`) apontam para eventos existentes
