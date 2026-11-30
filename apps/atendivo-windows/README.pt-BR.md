# Atendivo para Windows

O instalador NSIS configura o Atendivo por usuário, instala o leitor Node embutido, inicia a interface interna, ativa a abertura no login e abre o QR no primeiro uso. O uso normal depois disso é automático: o serviço reinicia junto com o Windows, reconecta a sessão salva e revisa a fila a cada três minutos.

## Privacidade e dados

- O processo Node fica local, escutando somente em `127.0.0.1` numa porta aleatória. O token de loopback é criado em memória a cada inicialização e não aparece na interface.
- Banco, histórico e sessão WhatsApp ficam em `%APPDATA%\Atendivo\data`; atualizações preservam esse diretório.
- A interface recebe apenas grupos do tipo `group` cujo nome começa com `VCD +`; mensagens são texto inerte e somente leitura. Não existe rota de envio.
- A configuração inicia com IA desligada. Nenhuma chave de API é embutida.
- Fechar a janela deixa o aplicativo na bandeja; escolha **Sair** no menu da bandeja para encerrar o leitor. O Atendivo volta a iniciar no próximo login do Windows.

## Compilar o instalador no GitHub Actions

O workflow `Build Atendivo Windows` compila em `windows-latest` e publica o `.exe` como artifact do run. O build inclui o `node.exe` LTS usado pelo leitor, sem exigir Node instalado no computador do cliente. O instalador é por usuário, cria atalhos, abre o app ao concluir e configura o início junto com o Windows.

Para criar uma atualização, incremente `version` em `package.json` e publique uma tag `atendivo-v<versão>` neste repositório. O workflow de tag gera a release estável com `latest.yml`, `Atendivo-Windows-Setup.exe` e `Atendivo-Windows-Setup.exe.blockmap`; o app procura releases estáveis, baixa a atualização e instala ao encerrar.

O canal configurado é `AGENCIAVCD/atendivo`; somente tags `atendivo-vX.Y.Z` deste app são consideradas, separadas de outros produtos. A primeira instalação funciona sem chave de API; a análise de trabalho fica local e o processo de leitura atualiza a fila a cada três minutos.

## Desenvolvimento local

```powershell
npm ci
npm ci --prefix agent --omit=dev
Copy-Item (Get-Command node).Source agent/runtime/node.exe
npm test
npm start
```

Para desenvolvimento local em macOS/Linux, defina `ATENDIVO_NODE_BIN` para um Node 24+ e inicie a aplicação pelo Electron. O artefacto Windows é sempre compilado no runner Windows do GitHub Actions.
