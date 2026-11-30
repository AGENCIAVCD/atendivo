# Atendivo

Aplicativo desktop de leitura local para revisão de conversas profissionais do WhatsApp. A versão Windows abre o QR no próprio painel, mantém o leitor local, mostra Radar e conversas numa única janela e verifica releases públicas deste repositório.

## Windows

- O instalador por usuário cria atalhos, abre o Atendivo ao concluir e configura início com o Windows.
- No primeiro uso, leia o QR mostrado dentro do Atendivo. Depois, a sessão salva reconecta sozinha e a fila é revisada a cada três minutos.
- O leitor é somente leitura: não envia mensagens. O painel mostra apenas grupos `VCD +`; nenhum provedor de IA ou chave de API é necessário.
- Histórico e sessão ficam no perfil local do Windows em `%APPDATA%\Atendivo\data`. O instalador não contém dados de conta.

## Desenvolvimento e versões

O app Windows está em [`apps/atendivo-windows`](apps/atendivo-windows). Pull requests e pushes à branch `renan/atendivo-windows` executam testes e criam um artifact de prévia. Para publicar atualização automática, aumente a versão em `apps/atendivo-windows/package.json` e crie a tag `atendivo-vX.Y.Z`; a Action compila e publica a release com o instalador e `latest.yml`.

O processo de build instala um runtime Node junto com o aplicativo, portanto o cliente não precisa instalar Node ou configurar um servidor. Dados de sessão, bases locais, tokens e credenciais não devem ser commitados.
