# 09 · Privacidade e enquadramento laboral

> **Importante:** este documento **não** é parecer jurídico. Lista pontos que o produto deve suportar e que têm de ser **validados por um jurista moçambicano** antes do piloto. O Tursiops X não valida conformidade legal das políticas configuradas pelo cliente.

## Pontos a validar — Lei do Trabalho (Lei n.º 13/2023), arts. 7.º a 11.º
O prompt mestre referencia estes artigos no contexto de dados pessoais e privacidade do trabalhador. Perguntas para o jurista:
1. Que dados pessoais o empregador pode recolher e com que finalidade declarada?
2. Regras de acesso, rectificação e conhecimento pelo trabalhador dos seus dados.
3. Limites ao tratamento de dados de saúde e informação clínica (justificativos médicos).
4. Confidencialidade de comunicações e documentos pessoais do trabalhador.
5. Prazos de conservação após cessação do vínculo.
6. Implicações de armazenamento fora do território nacional.

O produto foi desenhado para **suportar** qualquer resposta: finalidade por campo, classificação, retenção configurável, acesso do titular, exportação dos próprios dados, auditoria de acessos.

## Inventário de dados
| Dado | Finalidade | Classificação | Quem acede | Retenção (proposta, a validar) | Base legal |
|---|---|---|---|---|---|
| Nome, n.º, função, unidade | gestão da relação laboral | interno | RH, gestor (equipa), próprio | duração + N anos | a confirmar |
| Email/telefone profissional | comunicação | interno | RH, gestor, próprio | duração | a confirmar |
| NUIT, documento de identificação | obrigações do empregador | confidencial (cifrado) | RH, próprio | a confirmar | a confirmar |
| Contacto de emergência | segurança | confidencial | RH, próprio | duração | consentimento? a confirmar |
| Saldos e pedidos de férias | gestão do tempo | interno | RH, gestor, próprio | a confirmar | a confirmar |
| Justificativos médicos | justificação de ausência | **altamente restrito** | papel dedicado, próprio | mínimo necessário | a confirmar |
| Contratos | relação laboral | confidencial | RH, próprio | a confirmar | a confirmar |
| Logs de auditoria | segurança, prova | interno | Admin, Auditor | a confirmar | interesse legítimo? a confirmar |

## Direitos do titular (funcionalidades)
Ver os próprios dados · pedir rectificação (fluxo com auditoria) · descarregar os próprios documentos publicados · saber quem acedeu a dados confidenciais (a avaliar com o jurista).

## Papéis
Cliente = responsável pelo tratamento; Tursiops X = subcontratante (contrato de processamento de dados a redigir).
