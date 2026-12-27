# A JANELA do TCF-Raio-Instalar.exe: o que o cliente vê enquanto o TCF Raio é instalado.
# Chamado SÓ pelo .exe (NSIS), num PowerShell 5.1 sem console, antes de qualquer página do assistente.
#
# Esta janela é só APRESENTAÇÃO. Quem instala continua sendo o instalar-pelo-exe.ps1 (as mesmas
# recusas, a mesma conferência do pacote, o mesmo instalar.ps1 DO PACOTE), chamado daqui com os
# mesmos argumentos que o assistente antigo usa. A janela lê as linhas dele e o arquivo -Resultado.
# Ela NÃO lê nem toca em nada dentro da pasta do TCF Raio (%LOCALAPPDATA%\TCF Raio): olhar aquela
# pasta durante a troca do programa poderia atrapalhar a troca. O que ela observa por conta própria:
#   - o tamanho da pasta temporária onde o pacote é aberto (para a barra da 1ª etapa);
#   - se a janela do TCF Raio já apareceu (para só fechar depois dela).
#
# Código de saída, lido pelo .exe:
#   0  a ponte confirmou a instalação (ou ensaio de imagem sem instalação).
#  10  cancelado antes de iniciar, o EXE retorna 1.
#  11  erro de instalação, o EXE retorna 2.
#   9  a janela não pôde ser desenhada e NADA foi começado: o .exe segue no assistente clássico;
#   8  a janela caiu depois de começar: o .exe avisa e fecha.
#
# -Ensaio <estado> desenha um estado parado, sem instalar nada (para conferir o desenho):
#   inicial, etapa1, etapa2, baixando, navegador, abrindo, pronto, atualizado, aviso, semjanela, erro, errolongo
# -Foto <arquivo.png> [-Escala 1.5] grava o desenho do ensaio num PNG e sai (confere 125 % e 150 %).
param(
    [string]$Pacote = '',
    [string]$Sha256 = '',
    [string]$Resultado = '',
    [string]$Versao = '',
    [string]$Ensaio = '',
    [string]$Foto = '',
    [double]$Escala = 1
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$E = @{
    confirmado = $false; iniciou = $false; podeFechar = $true; fase = 'inicial'; etapa = 0
    processo = $null; leitura = $null; buffer = $null; resto = ''; sobra = $null; fimSaida = $false; erros = $null
    totalPacote = [int64]0; baixando = $false; baixou = $false; amostras = $null; ultimoPrazo = [DateTime]::MinValue; prazo = ''
    lancou = $false; saiuEm = $null; atualizado = $false; aviso = ''; fecharEm = $null; fracao = -1.0
}
$registroJanela = $null
if ($env:TEMP) { $registroJanela = Join-Path $env:TEMP 'tcf-raio-janela.log' }
function Write-TcfJanelaLog([string]$Texto) {
    if (!$registroJanela) { return }
    try { [IO.File]::AppendAllText($registroJanela, ([DateTimeOffset]::Now.ToString('o') + ' ' + $Texto + "`r`n"), [Text.Encoding]::UTF8) } catch {}
}

try {
    if (!$Ensaio) {
        if (!$Pacote -or !$Sha256 -or !$Resultado) { throw 'Faltam -Pacote, -Sha256 e -Resultado.' }
        $ponte = Join-Path $PSScriptRoot 'instalar-pelo-exe.ps1'
        if (!(Test-Path -LiteralPath $ponte -PathType Leaf)) { throw 'Falta o instalar-pelo-exe.ps1 ao lado da janela.' }
    }
    Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Instalar o TCF Raio" Width="592" Height="456"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent" ResizeMode="NoResize"
        WindowStartupLocation="CenterScreen" ShowInTaskbar="True" ShowActivated="True"
        UseLayoutRounding="True" SnapsToDevicePixels="True"
        TextOptions.TextFormattingMode="Display"
        FontFamily="Segoe UI" FontSize="14.5" Foreground="#F2F2F3">
  <Window.Resources>
    <SolidColorBrush x:Key="Texto" Color="#F2F2F3"/>
    <SolidColorBrush x:Key="Suave" Color="#A9ABB5"/>
    <SolidColorBrush x:Key="Fraco" Color="#80838E"/>
    <SolidColorBrush x:Key="Ambar" Color="#FFCB05"/>
    <LinearGradientBrush x:Key="AmbarDeitado" StartPoint="0,0" EndPoint="1,0">
      <GradientStop Color="#FFCB05" Offset="0"/><GradientStop Color="#FFB000" Offset="1"/>
    </LinearGradientBrush>
    <LinearGradientBrush x:Key="AmbarEmPe" StartPoint="0,0" EndPoint="0,1">
      <GradientStop Color="#FFD21F" Offset="0"/><GradientStop Color="#FFB000" Offset="1"/>
    </LinearGradientBrush>

    <Style x:Key="Foco">
      <Setter Property="Control.Template">
        <Setter.Value>
          <ControlTemplate>
            <Rectangle Margin="-4" RadiusX="24" RadiusY="24" Stroke="#FFD84D" StrokeThickness="2" SnapsToDevicePixels="True"/>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="FocoMiudo">
      <Setter Property="Control.Template">
        <Setter.Value>
          <ControlTemplate>
            <Rectangle Margin="-3" RadiusX="6" RadiusY="6" Stroke="#FFD84D" StrokeThickness="2" SnapsToDevicePixels="True"/>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Principal" TargetType="Button">
      <Setter Property="Foreground" Value="#141414"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="FontSize" Value="14.5"/>
      <Setter Property="Height" Value="40"/>
      <Setter Property="MinWidth" Value="128"/>
      <Setter Property="Padding" Value="26,0,26,1"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{StaticResource Foco}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Grid>
              <Border x:Name="fundo" CornerRadius="20" Background="{StaticResource AmbarEmPe}"/>
              <Border x:Name="luz" CornerRadius="20" Background="White" Opacity="0"/>
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" Margin="{TemplateBinding Padding}"/>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="luz" Property="Opacity" Value="0.22"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="luz" Property="Opacity" Value="0"/><Setter TargetName="fundo" Property="Opacity" Value="0.82"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Segundo" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource Texto}"/>
      <Setter Property="FontSize" Value="14.5"/>
      <Setter Property="Height" Value="40"/>
      <Setter Property="MinWidth" Value="104"/>
      <Setter Property="Padding" Value="22,0,22,1"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{StaticResource Foco}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="fundo" CornerRadius="20" Background="#00FFFFFF" BorderBrush="#3D3F49" BorderThickness="1">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" Margin="{TemplateBinding Padding}"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="fundo" Property="Background" Value="#17181D"/><Setter TargetName="fundo" Property="BorderBrush" Value="#565966"/></Trigger>
              <Trigger Property="IsPressed" Value="True"><Setter TargetName="fundo" Property="Background" Value="#101116"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Elo" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource Fraco}"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{StaticResource FocoMiudo}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Background="#00FFFFFF" Padding="0,6,0,6">
              <TextBlock x:Name="t" Text="{TemplateBinding Content}" Foreground="{TemplateBinding Foreground}"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="t" Property="Foreground" Value="#F2F2F3"/><Setter TargetName="t" Property="TextDecorations" Value="Underline"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="BotaoX" TargetType="Button">
      <Setter Property="Width" Value="32"/>
      <Setter Property="Height" Value="32"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{StaticResource FocoMiudo}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="fundo" CornerRadius="8" Background="#00FFFFFF">
              <Path x:Name="x" Data="M 0,0 L 10,10 M 10,0 L 0,10" Stroke="#8E909A" StrokeThickness="1.5" StrokeStartLineCap="Round" StrokeEndLineCap="Round" HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="fundo" Property="Background" Value="#1C1D23"/><Setter TargetName="x" Property="Stroke" Value="#F2F2F3"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Polegar" TargetType="Thumb">
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Thumb"><Border CornerRadius="2" Background="#3D3F49"/></ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="SemBotao" TargetType="RepeatButton">
      <Setter Property="Focusable" Value="False"/>
      <Setter Property="Template">
        <Setter.Value><ControlTemplate TargetType="RepeatButton"><Border Background="#00FFFFFF"/></ControlTemplate></Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="4"/>
      <Setter Property="MinWidth" Value="4"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Border CornerRadius="2" Background="#14FFFFFF">
              <Track x:Name="PART_Track" IsDirectionReversed="True">
                <Track.DecreaseRepeatButton><RepeatButton Style="{StaticResource SemBotao}" Command="ScrollBar.PageUpCommand"/></Track.DecreaseRepeatButton>
                <Track.Thumb><Thumb Style="{StaticResource Polegar}"/></Track.Thumb>
                <Track.IncreaseRepeatButton><RepeatButton Style="{StaticResource SemBotao}" Command="ScrollBar.PageDownCommand"/></Track.IncreaseRepeatButton>
              </Track>
            </Border>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid x:Name="Raiz" Margin="16">
    <Border CornerRadius="14" Background="#0B0C10">
      <Border.Effect><DropShadowEffect BlurRadius="22" ShadowDepth="6" Direction="270" Opacity="0.5" Color="Black"/></Border.Effect>
    </Border>
    <Grid Width="560" Height="424">
      <Grid.Clip><RectangleGeometry Rect="0,0,560,424" RadiusX="14" RadiusY="14"/></Grid.Clip>

      <!-- O raio da marca, grande, saindo pela borda: apagado enquanto trabalha, aceso no «Pronto». -->
      <Rectangle x:Name="Raio" Width="430" Height="430" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="236,8,0,0"
                 Fill="{StaticResource AmbarEmPe}" Opacity="0.06" IsHitTestVisible="False"/>
      <Border CornerRadius="14" BorderBrush="#1CFFFFFF" BorderThickness="1" IsHitTestVisible="False"/>

      <StackPanel Orientation="Horizontal" HorizontalAlignment="Left" VerticalAlignment="Top" Margin="36,30,0,0" IsHitTestVisible="False">
        <Image x:Name="Logo" Width="30" Height="30" RenderOptions.BitmapScalingMode="HighQuality"/>
        <TextBlock Text="TCF Raio" FontWeight="SemiBold" FontSize="15" Margin="11,0,0,1" VerticalAlignment="Center"/>
      </StackPanel>
      <Button x:Name="Fechar" Style="{StaticResource BotaoX}" HorizontalAlignment="Right" VerticalAlignment="Top" Margin="0,14,14,0" ToolTip="Fechar"/>

      <Grid Margin="36,100,36,30">
        <Grid.RowDefinitions><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>

        <DockPanel Grid.Row="0" LastChildFill="True">
          <TextBlock x:Name="Titulo" DockPanel.Dock="Top" FontSize="27" FontWeight="SemiBold" TextWrapping="Wrap" LineHeight="33" LineStackingStrategy="BlockLineHeight"
                     HorizontalAlignment="Left" TextOptions.TextFormattingMode="Ideal"/>

          <StackPanel x:Name="PainelFrases" DockPanel.Dock="Top" HorizontalAlignment="Left" Margin="0,12,0,0">
            <TextBlock x:Name="Frase" Foreground="{StaticResource Suave}" TextWrapping="Wrap" LineHeight="22" LineStackingStrategy="BlockLineHeight"/>
            <TextBlock x:Name="Frase2" Foreground="{StaticResource Suave}" TextWrapping="Wrap" LineHeight="22" LineStackingStrategy="BlockLineHeight" Margin="0,8,0,0"/>
          </StackPanel>

          <StackPanel x:Name="PainelBarra" DockPanel.Dock="Top" Margin="0,30,0,0" Visibility="Collapsed">
            <Grid x:Name="Barra" Height="6">
              <Grid.ColumnDefinitions>
                <ColumnDefinition Width="*"/><ColumnDefinition Width="6"/><ColumnDefinition Width="*"/><ColumnDefinition Width="6"/>
                <ColumnDefinition Width="*"/><ColumnDefinition Width="6"/><ColumnDefinition Width="*"/><ColumnDefinition Width="6"/><ColumnDefinition Width="*"/>
              </Grid.ColumnDefinitions>
            </Grid>
            <DockPanel Margin="0,12,0,0" LastChildFill="True">
              <TextBlock x:Name="Porcento" DockPanel.Dock="Right" FontSize="13" FontWeight="SemiBold" Foreground="{StaticResource Texto}" Margin="12,0,0,0"/>
              <TextBlock x:Name="Etapa" FontSize="12.5" Foreground="{StaticResource Fraco}" TextTrimming="CharacterEllipsis"/>
            </DockPanel>
          </StackPanel>

          <ScrollViewer x:Name="PainelErro" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Margin="0,12,0,12" Visibility="Collapsed" Focusable="False">
            <StackPanel Margin="0,0,14,0">
              <TextBlock x:Name="OQue" Foreground="{StaticResource Suave}" TextWrapping="Wrap" LineHeight="22" LineStackingStrategy="BlockLineHeight"/>
              <TextBlock x:Name="RotuloPassos" Text="O que fazer" FontWeight="SemiBold" FontSize="13.5" Margin="0,16,0,4"/>
              <StackPanel x:Name="Passos"/>
            </StackPanel>
          </ScrollViewer>
        </DockPanel>

        <DockPanel Grid.Row="1" LastChildFill="False" Height="40">
          <Button x:Name="BotaoA" DockPanel.Dock="Left" Style="{StaticResource Principal}" Visibility="Collapsed"/>
          <Button x:Name="BotaoB" DockPanel.Dock="Left" Style="{StaticResource Segundo}" Margin="10,0,0,0" Visibility="Collapsed"/>
          <TextBlock x:Name="Nota" DockPanel.Dock="Left" FontSize="12.5" Foreground="{StaticResource Fraco}" VerticalAlignment="Center" Visibility="Collapsed"/>
          <Button x:Name="Detalhes" DockPanel.Dock="Right" Style="{StaticResource Elo}" Content="Ver detalhes" VerticalAlignment="Center" Visibility="Collapsed"/>
          <TextBlock x:Name="Rodape" DockPanel.Dock="Right" FontSize="12.5" Foreground="{StaticResource Fraco}" VerticalAlignment="Center"/>
        </DockPanel>
      </Grid>
    </Grid>
  </Grid>
</Window>
'@
    $janela = [Windows.Markup.XamlReader]::Parse($xaml)
    $U = @{}
    foreach ($nome in 'Raiz', 'Raio', 'Logo', 'Fechar', 'Titulo', 'PainelFrases', 'Frase', 'Frase2', 'PainelBarra', 'Barra', 'Porcento', 'Etapa', 'PainelErro', 'OQue', 'RotuloPassos', 'Passos', 'BotaoA', 'BotaoB', 'Nota', 'Detalhes', 'Rodape') {
        $U[$nome] = $janela.FindName($nome)
    }
    $pincel = New-Object Windows.Media.BrushConverter
    $suave = $janela.FindResource('Suave')
    $ambar = $janela.FindResource('Ambar')

    # --- marca: letra do site (Geist), logo oficial e o raio tirado dela. Sem algum arquivo, a janela abre do mesmo jeito. ---
    try {
        if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'Geist-Regular.ttf') -PathType Leaf) {
            $janela.FontFamily = New-Object Windows.Media.FontFamily((New-Object Uri(($PSScriptRoot.TrimEnd('\') + '\'))), './#Geist, Segoe UI')
        }
    } catch { Write-TcfJanelaLog ('letra: ' + $_.Exception.Message) }
    function Read-TcfImagem([string]$Nome) {
        $caminho = Join-Path $PSScriptRoot $Nome
        $imagem = New-Object Windows.Media.Imaging.BitmapImage
        $imagem.BeginInit()
        $imagem.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
        $imagem.UriSource = New-Object Uri($caminho)
        $imagem.EndInit()
        $imagem.Freeze()
        return $imagem
    }
    try { $U.Logo.Source = Read-TcfImagem 'logo.png' } catch { Write-TcfJanelaLog ('logo: ' + $_.Exception.Message) }
    try {
        $mascara = New-Object Windows.Media.ImageBrush((Read-TcfImagem 'raio.png'))
        $mascara.Stretch = [Windows.Media.Stretch]::Uniform
        $U.Raio.OpacityMask = $mascara
    } catch { $U.Raio.Visibility = 'Collapsed'; Write-TcfJanelaLog ('raio: ' + $_.Exception.Message) }
    try { $janela.Icon = [Windows.Media.Imaging.BitmapFrame]::Create((New-Object Uri((Join-Path $PSScriptRoot 'tcf-raio.ico')))) } catch { Write-TcfJanelaLog ('ícone: ' + $_.Exception.Message) }
    # Na barra de tarefas a janela é do TCF Raio, e não mais um botão do «Windows PowerShell»: identidade própria
    # para este processo, pela função que o próprio WPF já traz (sem compilar nada). Se faltar, só muda o ícone.
    try {
        $nativos = [Windows.Window].Assembly.GetType('Standard.NativeMethods')
        $definir = $nativos.GetMethod('SetCurrentProcessExplicitAppUserModelID', [Reflection.BindingFlags]'Static,Public,NonPublic')
        [void]$definir.Invoke($null, @('TCFRaio.Instalador'))
    } catch { Write-TcfJanelaLog ('barra de tarefas: ' + $_.Exception.Message) }

    # --- a barra: uma só, em cinco trechos (um por etapa) ---
    $trechos = @()
    for ($i = 0; $i -lt 5; $i++) {
        $trilho = New-Object Windows.Controls.Border
        $trilho.CornerRadius = New-Object Windows.CornerRadius(3)
        $trilho.Background = $pincel.ConvertFromString('#1FFFFFFF')
        $trilho.ClipToBounds = $true
        [Windows.Controls.Grid]::SetColumn($trilho, $i * 2)
        $miolo = New-Object Windows.Controls.Grid
        $cheio = New-Object Windows.Controls.Border
        $cheio.CornerRadius = New-Object Windows.CornerRadius(3)
        $cheio.Background = $janela.FindResource('AmbarDeitado')
        $cheio.HorizontalAlignment = 'Left'
        $cheio.Width = 0
        $faisca = New-Object Windows.Shapes.Rectangle
        $faisca.Width = 54
        $faisca.HorizontalAlignment = 'Left'
        $faisca.Visibility = 'Collapsed'
        $degrade = New-Object Windows.Media.LinearGradientBrush
        $degrade.StartPoint = New-Object Windows.Point(0, 0)
        $degrade.EndPoint = New-Object Windows.Point(1, 0)
        $degrade.GradientStops.Add((New-Object Windows.Media.GradientStop([Windows.Media.Color]::FromArgb(0, 255, 190, 0), 0.0)))
        $degrade.GradientStops.Add((New-Object Windows.Media.GradientStop([Windows.Media.Color]::FromArgb(235, 255, 203, 5), 0.5)))
        $degrade.GradientStops.Add((New-Object Windows.Media.GradientStop([Windows.Media.Color]::FromArgb(0, 255, 190, 0), 1.0)))
        $faisca.Fill = $degrade
        $faisca.RenderTransform = New-Object Windows.Media.TranslateTransform(-54, 0)
        [void]$miolo.Children.Add($cheio)
        [void]$miolo.Children.Add($faisca)
        $trilho.Child = $miolo
        [void]$U.Barra.Children.Add($trilho)
        $trechos += @{ trilho = $trilho; cheio = $cheio; faisca = $faisca }
    }
    $comMovimento = $true
    try { $comMovimento = [bool][Windows.SystemParameters]::ClientAreaAnimation } catch {}

    function Start-TcfAnimacao($Alvo, $Propriedade, [double]$Para, [int]$Ms) {
        if (!$comMovimento -or $Foto) { $Alvo.BeginAnimation($Propriedade, $null); $Alvo.SetValue($Propriedade, $Para); return }
        $a = New-Object Windows.Media.Animation.DoubleAnimation
        $a.To = $Para
        $a.Duration = New-Object Windows.Duration([TimeSpan]::FromMilliseconds($Ms))
        $suavizar = New-Object Windows.Media.Animation.CubicEase
        $suavizar.EasingMode = 'EaseOut'
        $a.EasingFunction = $suavizar
        $Alvo.BeginAnimation($Propriedade, $a)
    }
    function Get-TcfLarguraTrecho { $l = $trechos[0].trilho.ActualWidth; if ($l -le 0) { $l = 117.5 }; return $l }
    function Set-TcfFaisca($Trecho, [bool]$Ligada) {
        $transformacao = $Trecho.faisca.RenderTransform
        if (!$Ligada) {
            $transformacao.BeginAnimation([Windows.Media.TranslateTransform]::XProperty, $null)
            $Trecho.faisca.Visibility = 'Collapsed'
            return
        }
        if ($Trecho.faisca.Visibility -eq 'Visible') { return }
        $Trecho.faisca.Visibility = 'Visible'
        $largura = Get-TcfLarguraTrecho
        if (!$comMovimento -or $Foto) { $transformacao.X = ($largura - 54) / 2; return }
        $a = New-Object Windows.Media.Animation.DoubleAnimation
        $a.From = -54.0
        $a.To = $largura
        $a.Duration = New-Object Windows.Duration([TimeSpan]::FromMilliseconds(1500))
        $a.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
        $suavizar = New-Object Windows.Media.Animation.SineEase
        $suavizar.EasingMode = 'EaseInOut'
        $a.EasingFunction = $suavizar
        $transformacao.BeginAnimation([Windows.Media.TranslateTransform]::XProperty, $a)
    }
    # Etapa 1 a 5; -Fracao de 0 a 1 quando há medida de verdade, negativa quando não há (faísca discreta no trecho).
    function Set-TcfBarra([int]$Numero, [double]$Fracao) {
        if ($Numero -lt $E.etapa) { return }
        if ($Numero -eq $E.etapa -and $Fracao -ge 0 -and $Fracao -lt $E.fracao) { $Fracao = $E.fracao }
        $E.etapa = $Numero
        $E.fracao = $Fracao
        $largura = Get-TcfLarguraTrecho
        for ($i = 0; $i -lt 5; $i++) {
            $t = $trechos[$i]
            $t.cheio.BeginAnimation([Windows.UIElement]::OpacityProperty, $null)
            if ($i + 1 -lt $Numero) { Set-TcfFaisca $t $false; Start-TcfAnimacao $t.cheio ([Windows.FrameworkElement]::WidthProperty) $largura 260 }
            elseif ($i + 1 -gt $Numero) { Set-TcfFaisca $t $false; Start-TcfAnimacao $t.cheio ([Windows.FrameworkElement]::WidthProperty) 0 1 }
            elseif ($Fracao -lt 0) { Start-TcfAnimacao $t.cheio ([Windows.FrameworkElement]::WidthProperty) 0 1; Set-TcfFaisca $t $true }
            else { Set-TcfFaisca $t $false; Start-TcfAnimacao $t.cheio ([Windows.FrameworkElement]::WidthProperty) ([math]::Max(0.0, [math]::Min(1.0, $Fracao)) * $largura) 320 }
        }
        if ($Fracao -ge 0) { $U.Porcento.Text = ([int][math]::Floor([math]::Min(1.0, $Fracao) * 100.0)).ToString() + '%' } else { $U.Porcento.Text = '' }
    }
    # Trecho cheio que ainda trabalha (o navegador já chegou e está sendo arrumado): respira, sem número.
    function Start-TcfPulso([int]$Numero) {
        $U.Porcento.Text = ''
        if (!$comMovimento -or $Foto) { return }
        $a = New-Object Windows.Media.Animation.DoubleAnimation
        $a.From = 1.0
        $a.To = 0.45
        $a.Duration = New-Object Windows.Duration([TimeSpan]::FromMilliseconds(900))
        $a.AutoReverse = $true
        $a.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
        $suavizar = New-Object Windows.Media.Animation.SineEase
        $suavizar.EasingMode = 'EaseInOut'
        $a.EasingFunction = $suavizar
        $trechos[$Numero - 1].cheio.BeginAnimation([Windows.UIElement]::OpacityProperty, $a)
    }
    function Set-TcfEtapaTexto([string]$Extra) {
        $texto = 'Etapa ' + $E.etapa + ' de 5'
        if ($Extra) { $texto += '  ·  ' + $Extra }
        $U.Etapa.Text = $texto
    }
    function Set-TcfFrase([string]$Texto) {
        if ($U.Frase.Text -ceq $Texto) { return }
        $U.Frase.Text = $Texto
        if ($comMovimento -and !$Foto) {
            $a = New-Object Windows.Media.Animation.DoubleAnimation
            $a.From = 0.25
            $a.To = 1
            $a.Duration = New-Object Windows.Duration([TimeSpan]::FromMilliseconds(260))
            $U.Frase.BeginAnimation([Windows.UIElement]::OpacityProperty, $a)
        }
    }
    function Set-TcfBotoes([string]$A, [string]$B, [bool]$Detalhes, [bool]$X) {
        if ($A) { $U.BotaoA.Content = $A; $U.BotaoA.Visibility = 'Visible' } else { $U.BotaoA.Visibility = 'Collapsed' }
        if ($B) { $U.BotaoB.Content = $B; $U.BotaoB.Visibility = 'Visible' } else { $U.BotaoB.Visibility = 'Collapsed' }
        if ($A) { $U.BotaoB.Margin = New-Object Windows.Thickness(10, 0, 0, 0) } else { $U.BotaoB.Margin = New-Object Windows.Thickness(0) }
        $U.Detalhes.Visibility = $(if ($Detalhes) { 'Visible' } else { 'Collapsed' })
        $U.Fechar.Visibility = $(if ($X) { 'Visible' } else { 'Hidden' })
        $U.BotaoA.IsDefault = [bool]$A
        $U.BotaoB.IsCancel = [bool]$B
    }
    function Set-TcfLayout([string]$Tipo, [double]$LarguraTexto) {
        $U.PainelFrases.Visibility = $(if ($Tipo -eq 'erro') { 'Collapsed' } else { 'Visible' })
        $U.PainelBarra.Visibility = $(if ($Tipo -eq 'barra') { 'Visible' } else { 'Collapsed' })
        $U.PainelErro.Visibility = $(if ($Tipo -eq 'erro') { 'Visible' } else { 'Collapsed' })
        $U.Titulo.MaxWidth = $LarguraTexto
        $U.PainelFrases.MaxWidth = $LarguraTexto
        $U.Nota.Visibility = 'Collapsed'
        $U.Rodape.Text = ''
    }

    # --- as telas ---
    function Show-TcfInicial {
        $E.fase = 'inicial'; $E.podeFechar = $true
        Set-TcfLayout 'texto' 400
        $U.Titulo.Text = 'Instalar o TCF Raio'
        $U.Frase.Text = 'Instala o programa e, na primeira vez, baixa a janela e o navegador que ele usa (cerca de 500 MB). Leva alguns minutos.'
        $U.Frase2.Text = 'Após instalar, volte à aba Instalar o TCF Raio e clique em Vincular este computador.'
        $U.Frase2.Visibility = 'Visible'
        Set-TcfBotoes 'Instalar' 'Cancelar' $false $true
        if ($Versao) { $U.Rodape.Text = 'Versão ' + $Versao }
        [void]$U.BotaoA.Focus()
    }
    function Show-TcfInstalando {
        $E.fase = 'instalando'; $E.podeFechar = $false
        Set-TcfLayout 'barra' 488
        $U.Titulo.Text = 'Instalando o TCF Raio'
        $U.Frase2.Visibility = 'Collapsed'
        Set-TcfBotoes '' '' $false $false
        $U.Nota.Text = 'Deixe esta janela aberta.'
        $U.Nota.Visibility = 'Visible'
        $U.Detalhes.Visibility = 'Visible'
        Start-TcfAnimacao $U.Raio ([Windows.UIElement]::OpacityProperty) 0.06 300
    }
    function Show-TcfAbrindo {
        $E.fase = 'abrindo'
        Set-TcfBarra 5 -1
        Set-TcfEtapaTexto ''
        Set-TcfFrase 'Abrindo o TCF Raio… Pode levar até um minuto.'
    }
    function Show-TcfPronto {
        $E.fase = 'pronto'; $E.podeFechar = $true
        $U.Titulo.Text = 'Pronto'
        $U.Frase2.Visibility = 'Collapsed'
        if ($E.aviso) {
            # Há um aviso para ler: a janela fica até a pessoa fechar.
            Set-TcfLayout 'erro' 488
            $U.OQue.Text = $(if ($E.atualizado) { 'O TCF Raio foi atualizado e a janela dele abriu.' } else { 'O TCF Raio inicia minimizado. No site, clique em Vincular este computador.' })
            $U.RotuloPassos.Text = 'Um aviso'
            $U.Passos.Children.Clear()
            [void]$U.Passos.Children.Add((New-TcfParagrafo $E.aviso))
            Set-TcfBotoes '' 'Fechar' $true $true
            # O proprietário mantém o aviso acima do painel, sem fixá-lo sobre outros programas.
            try {
                $painel = Get-Process -Id $obs.pid -ErrorAction Stop
                if ($painel.SessionId -eq $obs.sessao -and $painel.StartTime -eq $obs.inicio -and
                    $painel.Path -ieq $obs.exe -and $painel.MainWindowHandle -eq $obs.hwnd -and $obs.hwnd -ne [IntPtr]::Zero) {
                    $interop = [Windows.Interop.WindowInteropHelper]::new($janela)
                    $interop.Owner = $obs.hwnd
                    Add-Type -AssemblyName UIAutomationClient
                    if ([Windows.Automation.AutomationElement]::FocusedElement.Current.ProcessId -eq $painel.Id) {
                        [void]$janela.Activate()
                    }
                }
            } catch { Write-TcfJanelaLog 'Aviso mantido sem ativar a janela.' }
            if ($janela.IsActive) { [void]$U.BotaoB.Focus() }
            return
        }
        Set-TcfLayout 'texto' 300
        $U.Frase.Text = $(if ($E.atualizado) { "O TCF Raio foi atualizado.`nA janela dele abriu." } else { 'O TCF Raio inicia minimizado. No site, clique em Vincular este computador.' })
        Set-TcfBotoes '' '' $false $false
        Start-TcfAnimacao $U.Raio ([Windows.UIElement]::OpacityProperty) 0.92 700
        # Fecha sozinha para liberar a aba de instalação. Se o Windows deixou esta na frente,
        # ela mostra o «Pronto» por um instante e fecha sem alterar a janela que a pessoa escolheu.
        $E.fecharEm = [DateTime]::UtcNow.AddMilliseconds($(if ($janela.IsActive) { 2600 } else { 900 }))
    }
    function Show-TcfSemJanela {
        $E.fase = 'semjanela'; $E.podeFechar = $true
        Set-TcfLayout 'texto' 420
        $U.Titulo.Text = $(if ($E.atualizado) { 'O TCF Raio foi atualizado' } else { 'O TCF Raio foi instalado' })
        $U.Frase.Text = 'A janela dele ainda não apareceu. Abra pelo atalho «TCF Raio» da área de trabalho, ou clique no botão abaixo.'
        if ($E.aviso) { $U.Frase2.Text = 'Aviso: ' + $E.aviso; $U.Frase2.Visibility = 'Visible' } else { $U.Frase2.Visibility = 'Collapsed' }
        Set-TcfBotoes 'Abrir o TCF Raio' 'Fechar' $true $true
        try { [void]$janela.Activate() } catch {}
        [void]$U.BotaoA.Focus()
    }
    function New-TcfParagrafo([string]$Texto) {
        $t = New-Object Windows.Controls.TextBlock
        $t.Text = $Texto
        $t.TextWrapping = 'Wrap'
        $t.Foreground = $suave
        $t.LineHeight = 22
        $t.LineStackingStrategy = 'BlockLineHeight'
        return $t
    }
    function Show-TcfErro([string]$Mensagem) {
        $E.fase = 'erro'; $E.podeFechar = $true
        $lido = ConvertTo-TcfErroLegivel $Mensagem
        Set-TcfLayout 'erro' 488
        $U.Titulo.Text = 'A instalação não terminou'
        $U.OQue.Text = $lido.oque
        $U.RotuloPassos.Text = 'O que fazer'
        $U.Passos.Children.Clear()
        $n = 0
        foreach ($passo in $lido.passos) {
            $n++
            if (@($lido.passos).Count -eq 1) { [void]$U.Passos.Children.Add((New-TcfParagrafo $passo)); break }
            $linha = New-Object Windows.Controls.DockPanel
            $linha.Margin = New-Object Windows.Thickness(0, 4, 0, 0)
            $numero = New-Object Windows.Controls.TextBlock
            $numero.Text = $n.ToString() + '.'
            $numero.Width = 22
            $numero.Foreground = $ambar
            $numero.FontWeight = 'SemiBold'
            $numero.LineHeight = 22
            $numero.LineStackingStrategy = 'BlockLineHeight'
            [Windows.Controls.DockPanel]::SetDock($numero, 'Left')
            [void]$linha.Children.Add($numero)
            [void]$linha.Children.Add((New-TcfParagrafo $passo))
            [void]$U.Passos.Children.Add($linha)
        }
        $U.RotuloPassos.Visibility = $(if ($n) { 'Visible' } else { 'Collapsed' })
        Set-TcfBotoes $(if ($lido.repetir) { 'Tentar de novo' } else { '' }) 'Fechar' $true $true
        Start-TcfAnimacao $U.Raio ([Windows.UIElement]::OpacityProperty) 0.03 300
        try { [void]$janela.Activate() } catch {}
        if ($lido.repetir) { [void]$U.BotaoA.Focus() } else { [void]$U.BotaoB.Focus() }
    }

    # A mensagem que veio do instalador vira «o que aconteceu» + «o que fazer». O texto original, com a parte
    # técnica, já está no registro (Ver detalhes). Texto técnico ou em inglês nunca vai para a tela.
    function ConvertTo-TcfErroLegivel([string]$Mensagem) {
        $m = ([string]$Mensagem).Trim()
        $suporte = 'Se continuar, fale com o suporte: tcfraio.com.br/suporte.'
        $casos = @(
            @{ re = 'como administrador'; oque = 'O instalador foi aberto como administrador, e o TCF Raio só instala para o seu usuário do Windows. Nada foi instalado.'; passos = @('Feche esta janela.', 'Abra o instalador de novo com dois cliques, sem «Executar como administrador».'); repetir = $false },
            @{ re = '64 bits'; oque = 'Por enquanto o TCF Raio funciona só no Windows 10 ou 11 de 64 bits. Nada foi instalado.'; passos = @(); repetir = $false },
            @{ re = 'n(ã|a)o confere|confer(ê|e)ncia do pacote inv|n(ã|a)o foi encontrado dentro do instalador|veio incompleto|^Pacote incompleto|Vers(ã|a)o do pacote inv'; oque = 'O arquivo do instalador chegou alterado ou incompleto. Por segurança, nada foi instalado.'; passos = @('Baixe o instalador de novo em tcfraio.com.br.', 'Abra o arquivo novo.'); repetir = $false },
            @{ re = 'Outra instala(ç|c)(ã|a)o do TCF Raio est(á|a) em andamento'; oque = 'Outra instalação do TCF Raio já está em andamento neste computador.'; passos = @('Espere a outra instalação terminar.', 'Se não houver outra, clique em «Tentar de novo».'); repetir = $true },
            @{ re = 'O programa anterior est(á|a) inteiro em (.+?)\. Feche as janelas'; oque = 'A troca de versão não terminou. O programa anterior está inteiro, guardado em «{2}».'; passos = @('Feche as janelas do TCF Raio.', 'Clique em «Tentar de novo»: o instalador recoloca o programa anterior e continua.', $suporte); repetir = $true },
            @{ re = 'ainda n(ã|a)o liberou|ainda est(á|a) rodando|N(ã|a)o foi poss(í|i)vel parar o agente'; oque = 'O Windows ainda não liberou a versão do TCF Raio que estava aberta. O programa anterior continua como estava.'; passos = @('Feche as janelas do TCF Raio.', 'Clique em «Tentar de novo».', $suporte); repetir = $true },
            @{ re = 'c(ó|o)pia do pacote est(á|a) incompleta'; oque = 'Os arquivos do TCF Raio não foram copiados por inteiro. O programa anterior, se havia, continua como estava.'; passos = @('Veja se há espaço livre no disco.', 'Clique em «Tentar de novo».', $suporte); repetir = $true }
        )
        foreach ($caso in $casos) {
            if ($m -match $caso.re) {
                $oque = $caso.oque
                if ($oque.Contains('{2}')) { $oque = $oque.Replace('{2}', $Matches[2]) }
                return @{ oque = $oque; passos = $caso.passos; repetir = $caso.repetir }
            }
        }
        # Frase nossa, em português com acento e sem cara de exceção: vai inteira (as recusas de segurança dizem o que fazer).
        $tecnica = ($m -match 'Exception|exce(ç|c)(ã|a)o|argument|denied|negado|\bat line\b|^A instalação parou|HRESULT|0x[0-9A-Fa-f]{6,}|\\\\\?\\') -or ($m -notmatch '[^\x00-\x7f]')
        if ($m -and !$tecnica) {
            return @{ oque = $m; passos = @('Se precisar de ajuda, fale com o suporte: tcfraio.com.br/suporte.'); repetir = $true }
        }
        if ($m -match 'Feche as janelas do TCF Raio e abra o instalador de novo') {
            return @{ oque = 'O Windows não deixou trocar os arquivos do TCF Raio. Em geral é porque alguma janela dele ainda estava aberta. O programa anterior continua como estava.'; passos = @('Feche as janelas do TCF Raio.', 'Clique em «Tentar de novo».', $suporte); repetir = $true }
        }
        return @{ oque = 'Algo impediu a instalação de terminar.'; passos = @('Feche as janelas do TCF Raio, se houver alguma aberta.', 'Clique em «Tentar de novo».', $suporte); repetir = $true }
    }

    # O aviso do fim (o instalar.ps1 pode juntar mais de um) passa pelo mesmo filtro: a frase conhecida vai em
    # português claro; o pedaço técnico (às vezes em inglês e cortado na largura do console) fica só no registro.
    function ConvertTo-TcfAvisoLegivel([string]$Aviso) {
        $a = ([string]$Aviso).Trim()
        if (!$a) { return '' }
        $frases = @()
        if ($a -match 'instala(ç|c)(ã|a)o anterior do TCF Raio tinha parado no meio.+?guardado em «([^»]+)»') {
            $frases += 'A instalação anterior do TCF Raio tinha parado no meio. Nada do que ela deixou foi apagado: o vínculo ficou e o resto foi guardado em «' + $Matches[3] + '». Se não precisar de nada de lá, pode apagar essa pasta.'
        }
        if ($a -match 'Arquivos da vers(ã|a)o anterior foram preservados em (\S.*?)(?= A janela comum| O navegador| N(ã|a)o foi|$)') {
            $frases += 'Arquivos da versão anterior foram guardados em «' + $Matches[2].Trim() + '».'
        }
        if ($a -match 'A janela comum') {
            $frases += 'A janela comum está disponível. Tentaremos preparar o vidro na próxima instalação.'
        }
        if ($a -match 'navegador do TCF Raio n(ã|a)o foi instalado agora|tempor(á|a)rio do navegador') {
            $frases += 'O navegador do TCF Raio não foi instalado desta vez. O TCF Raio funciona sem ele e tenta de novo na próxima instalação.'
        }
        if ($frases.Count) { return ($frases -join ' ') }
        $tecnico = ($a -match 'Exception|exce(ç|c)(ã|a)o|argument|denied|negado|Cannot|HRESULT|0x[0-9A-Fa-f]{6,}') -or ($a -notmatch '[^\x00-\x7f]')
        if ($tecnico) { return 'A instalação terminou, mas deixou um aviso técnico. Ele está em «Ver detalhes».' }
        return $a
    }

    # --- o trabalho: o mesmo instalar-pelo-exe.ps1 de sempre, em outro PowerShell sem janela ---
    $utf16 = New-Object System.Text.UnicodeEncoding($false, $false)
    $obs = [hashtable]::Synchronized(@{ parar = $false; base = ''; medir = $false; bytes = [int64]0; procurar = $false; desde = [DateTime]::Now; janela = $false; pid = 0 })
    $obs.sessao = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $obs.raiz = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'TCF Raio'
    $observador = $null
    function Start-TcfObservador {
        if ($observador) { return }
        $obs.base = Split-Path -Parent $Pacote
        $script:observador = [powershell]::Create()
        [void]$observador.AddScript({
            param($o)
            function Test-TcfPainel($p, $o) {
                if ($p.SessionId -ne $o.sessao -or $p.StartTime -lt $o.desde -or $p.MainWindowHandle -eq [IntPtr]::Zero) { return $false }
                if ($p.ProcessName -eq 'electron' -and $p.Path -ine (Join-Path $o.raiz 'vidro\electron\electron.exe')) { return $false }
                # O navegador de reserva também é filho direto do programa.
                # Consulta apenas o PID do pai, sem argumentos ou URL da janela.
                $proc = Get-CimInstance -Query ("SELECT ParentProcessId FROM Win32_Process WHERE ProcessId=" + $p.Id) -ErrorAction Stop
                $pai = Get-Process -Id $proc.ParentProcessId -ErrorAction Stop
                return ($pai.SessionId -eq $o.sessao -and $pai.StartTime -ge $o.desde -and
                    $pai.StartTime -le $p.StartTime -and $pai.Path -ieq (Join-Path $o.raiz 'programa\node.exe'))
            }
            while (-not $o.parar) {
                try {
                    if ($o.medir) {
                        $soma = [int64]0
                        foreach ($pasta in [IO.Directory]::GetDirectories($o.base, 'pacote-*')) {
                            foreach ($arquivo in [IO.Directory]::EnumerateFiles($pasta, '*', [IO.SearchOption]::AllDirectories)) {
                                try { $soma += (New-Object IO.FileInfo($arquivo)).Length } catch {}
                            }
                        }
                        if ($soma -gt $o.bytes) { $o.bytes = $soma }
                    }
                    if ($o.procurar -and -not $o.janela) {
                        # A janela do TCF Raio é um navegador em modo aplicativo, num processo novo, filho do programa desta instalação.
                        foreach ($nome in 'electron', 'msedge', 'chrome', 'chromium', 'brave') {
                            if ($o.janela) { break }
                            foreach ($p in [Diagnostics.Process]::GetProcessesByName($nome)) {
                                try {
                                    if (!(Test-TcfPainel $p $o)) { continue }
                                    $o.pid = $p.Id; $o.inicio = $p.StartTime; $o.exe = $p.Path
                                    $o.hwnd = $p.MainWindowHandle; $o.janela = $true
                                    break
                                } catch {} finally { $p.Dispose() }
                            }
                        }
                    }
                } catch {}
                Start-Sleep -Milliseconds 300
            }
        }).AddArgument($obs)
        [void]$observador.BeginInvoke()
    }
    function Get-TcfTotalDoPacote {
        # Só o índice do zip (nomes e tamanhos), lido e fechado ANTES de a instalação começar.
        try {
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $zip = [IO.Compression.ZipFile]::OpenRead($Pacote)
            try { $total = [int64]0; foreach ($entrada in $zip.Entries) { $total += $entrada.Length }; return $total } finally { $zip.Dispose() }
        } catch { return [int64]0 }
    }
    function Start-TcfInstalacao {
        $E.confirmado = $false
        $E.iniciou = $true
        $E.etapa = 0; $E.fracao = -1.0; $E.baixando = $false; $E.baixou = $false; $E.lancou = $false; $E.saiuEm = $null
        $E.atualizado = $false; $E.aviso = ''; $E.resto = ''; $E.sobra = $null; $E.fimSaida = $false; $E.fecharEm = $null; $E.prazo = ''
        $E.amostras = New-Object System.Collections.ArrayList
        Show-TcfInstalando
        Set-TcfBarra 1 $(if ($E.totalPacote -gt 0) { 0 } else { -1 })
        Set-TcfEtapaTexto ''
        Set-TcfFrase 'Preparando os arquivos…'
        try { Remove-Item -LiteralPath $Resultado -Force -ErrorAction SilentlyContinue } catch {}
        $obs.desde = [DateTime]::Now; $obs.bytes = [int64]0; $obs.janela = $false; $obs.pid = 0; $obs.procurar = $false; $obs.medir = ($E.totalPacote -gt 0)
        Start-TcfObservador
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = Join-Path $PSHOME 'powershell.exe'
        $info.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $ponte + '" -Pacote "' + $Pacote + '" -Sha256 ' + $Sha256 + ' -Resultado "' + $Resultado + '" -AndamentoFino'
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $info.WorkingDirectory = Split-Path -Parent $Pacote
        $E.processo = [Diagnostics.Process]::Start($info)
        $E.erros = $E.processo.StandardError.ReadToEndAsync()
        $E.buffer = New-Object byte[] 8192
        $E.leitura = $E.processo.StandardOutput.BaseStream.ReadAsync($E.buffer, 0, $E.buffer.Length)
    }
    function Format-TcfPrazo([double]$Segundos) {
        if ($Segundos -lt 50) { return 'falta menos de 1 min' }
        return 'falta cerca de ' + ([int][math]::Max(1.0, [math]::Round($Segundos / 60.0))).ToString() + ' min'
    }
    function Read-TcfLinha([string]$Linha) {
        if ($Linha -match '^Aguardando o agente anterior') { Set-TcfBarra 2 -1; Set-TcfEtapaTexto ''; Set-TcfFrase 'Fechando a versão anterior…'; return }
        if ($Linha -match '^Aguardando o Windows liberar') { Set-TcfBarra 2 -1; Set-TcfEtapaTexto ''; Set-TcfFrase 'Esperando o Windows liberar a versão anterior… Se houver janela do TCF Raio aberta, feche.'; return }
        if ($Linha -eq 'Verificando a janela') {
            $obs.medir = $false
            Set-TcfBarra 3 -1; Set-TcfEtapaTexto ''; Set-TcfFrase 'Conferindo a janela do TCF Raio…'
            return
        }
        if ($Linha -match '^Baixando a janela: (\d+)%$') {
            $obs.medir = $false
            Set-TcfBarra 3 ([int]$Matches[1] / 100.0); Set-TcfEtapaTexto ''; Set-TcfFrase 'Baixando a janela do TCF Raio…'
            return
        }
        if ($Linha -eq 'Conferindo a janela') {
            Set-TcfBarra 3 1; Start-TcfPulso 3; Set-TcfEtapaTexto ''; Set-TcfFrase 'Preparando a janela do TCF Raio…'
            return
        }
        if ($Linha -cmatch '^TCF Raio atualizado\.') { $E.atualizado = $true }
        if ($Linha -match '^(Abrindo a janela do TCF Raio|TCF Raio atualizado\.)') {
            # O programa novo já está no lugar e a janela dele foi chamada: começa a procura por ela.
            $obs.medir = $false
            if (!$E.lancou) { $E.lancou = $true; $obs.procurar = $true }
            return
        }
        if ($Linha -eq 'Conferindo o navegador') {
            Set-TcfBarra 4 -1; Set-TcfEtapaTexto ''; Set-TcfFrase 'Conferindo o navegador do TCF Raio…'
            return
        }
        if ($Linha -match '^Baixando o navegador do TCF Raio \(uns') {
            $E.baixando = $true
            Set-TcfBarra 4 0; Set-TcfEtapaTexto ''; Set-TcfFrase 'Baixando o navegador que o TCF Raio usa…'
            return
        }
        if ($Linha -match '^Baixando o navegador do TCF Raio.\s+(\d+)% \(([\d,]+) MB de ([\d,]+) MB\)') {
            $E.baixando = $true
            $feito = [double]($Matches[2].Replace(',', '.')); $total = [double]($Matches[3].Replace(',', '.'))
            if ($total -le 0) { return }
            Set-TcfBarra 4 ($feito / $total)
            $agora = [DateTime]::UtcNow
            [void]$E.amostras.Add(@($agora, $feito))
            while ($E.amostras.Count -gt 2 -and ($agora - $E.amostras[0][0]).TotalSeconds -gt 12) { $E.amostras.RemoveAt(0) }
            # Tempo que falta: só com pelo menos 6 s de medida, e refeito a cada 3 s para não ficar piscando.
            $janelaDeMedida = ($agora - $E.amostras[0][0]).TotalSeconds
            if ($janelaDeMedida -ge 6 -and ($agora - $E.ultimoPrazo).TotalSeconds -ge 3) {
                $ritmo = ($feito - $E.amostras[0][1]) / $janelaDeMedida
                $E.prazo = $(if ($ritmo -gt 0.01 -and $feito -lt $total) { Format-TcfPrazo (($total - $feito) / $ritmo) } else { '' })
                $E.ultimoPrazo = $agora
            }
            $extra = ([int][math]::Floor($feito)).ToString() + ' de ' + ([int][math]::Round($total)).ToString() + ' MB'
            if ($E.prazo -and $feito -lt $total) { $extra += '  ·  ' + $E.prazo }
            Set-TcfEtapaTexto $extra
            if ($feito -ge $total) { $E.baixou = $true; $E.baixando = $false; Set-TcfBarra 4 1; Start-TcfPulso 4; Set-TcfEtapaTexto ''; Set-TcfFrase 'Preparando o navegador…' }
            elseif ($obs.janela) { Set-TcfFrase 'O TCF Raio iniciou. Terminando de baixar o navegador dele…' }
            else { Set-TcfFrase 'Baixando o navegador que o TCF Raio usa…' }
            return
        }
        if ($Linha -match '^Baixando o navegador do TCF Raio.\s+\(([\d,]+) MB\)') {
            $E.baixando = $true
            Set-TcfBarra 4 -1; Set-TcfEtapaTexto (([int][math]::Floor([double]($Matches[1].Replace(',', '.')))).ToString() + ' MB'); Set-TcfFrase 'Baixando o navegador que o TCF Raio usa…'
            return
        }
    }
    function Read-TcfResultado {
        try {
            if (Test-Path -LiteralPath $Resultado -PathType Leaf) { return @([IO.File]::ReadAllLines($Resultado, $utf16)) }
        } catch {}
        return @()
    }
    function Complete-TcfProcesso {
        $codigo = 1
        try { $E.processo.WaitForExit(); $codigo = $E.processo.ExitCode } catch {}
        try { $E.processo.Dispose() } catch {}
        $E.processo = $null
        $obs.medir = $false
        $partes = Read-TcfResultado
        if ($codigo -eq 0 -and $partes.Count -ge 2 -and $partes[0] -ceq 'ok') {
            $E.confirmado = $true
            $E.atualizado = ($partes[1] -ceq 'atualizado')
            if ($partes.Count -ge 3) { $E.aviso = ConvertTo-TcfAvisoLegivel $partes[2] }
            $E.saiuEm = [DateTime]::UtcNow
            if (!$E.lancou) { $E.lancou = $true; $obs.procurar = $true }
            Show-TcfAbrindo
            return
        }
        $obs.procurar = $false
        $mensagem = ''
        if ($partes.Count -ge 2 -and $partes[0] -ceq 'erro') { $mensagem = $partes[1] }
        if (!$mensagem) { $mensagem = 'A instalação parou sem dizer o motivo (código ' + $codigo + ').' }
        Show-TcfErro $mensagem
    }
    function Step-TcfRelogio {
        if ($E.fecharEm -and [DateTime]::UtcNow -ge $E.fecharEm) {
            $E.fecharEm = $null; $E.podeFechar = $true
            $janela.Close()
            return
        }
        if ($E.processo) {
            # Linhas do instalar-pelo-exe.ps1 (UTF-16LE, com a marca FF FE no começo).
            while ($E.leitura -and $E.leitura.IsCompleted) {
                $lidos = 0
                try { $lidos = $E.leitura.Result } catch { $lidos = 0 }
                if ($lidos -le 0) { $E.leitura = $null; $E.fimSaida = $true; break }
                $bytes = New-Object byte[] $lidos
                [Array]::Copy($E.buffer, $bytes, $lidos)
                if ($null -ne $E.sobra) { $bytes = [byte[]](@($E.sobra) + $bytes); $E.sobra = $null }
                if ($bytes.Length % 2) { $E.sobra = $bytes[$bytes.Length - 1]; $bytes = [byte[]]$bytes[0..($bytes.Length - 2)] }
                $E.resto += $utf16.GetString($bytes)
                $E.leitura = $E.processo.StandardOutput.BaseStream.ReadAsync($E.buffer, 0, $E.buffer.Length)
            }
            $linhas = $E.resto -split "`n"
            $E.resto = $linhas[$linhas.Count - 1]
            for ($i = 0; $i -lt $linhas.Count - 1; $i++) {
                $linha = $linhas[$i].Replace([string][char]0xFEFF, '').Trim()
                if ($linha) { Read-TcfLinha $linha }
            }
            # 1ª etapa: quanto do pacote já foi aberto na pasta temporária (medida de verdade, em bytes).
            if ($E.etapa -le 1 -and $E.totalPacote -gt 0) {
                $fracao = [math]::Min(1.0, [double]$obs.bytes / [double]$E.totalPacote)
                if ($fracao -ge 0.999) { $obs.medir = $false; Set-TcfBarra 2 -1; Set-TcfEtapaTexto ''; Set-TcfFrase 'Colocando o TCF Raio no computador…' }
                else { Set-TcfBarra 1 $fracao }
            }
            if ($E.fimSaida -and $E.processo.HasExited) { Complete-TcfProcesso }
            return
        }
        if ($E.fase -eq 'abrindo') {
            if ($obs.janela) { $obs.procurar = $false; Show-TcfPronto; return }
            # A janela do TCF Raio leva de 10 a 60 s para aparecer (medido na VM de testes); depois de 90 s, a pessoa
            # recebe o que fazer, e a procura continua: se a janela aparecer, esta fecha como no caminho normal.
            if ($E.saiuEm -and ([DateTime]::UtcNow - $E.saiuEm).TotalSeconds -ge 90) { Show-TcfSemJanela }
            return
        }
        if ($E.fase -eq 'semjanela' -and $obs.janela) { $obs.procurar = $false; Show-TcfPronto }
    }

    # --- ensaio: um estado parado, sem instalar nada ---
    function Show-TcfEnsaio([string]$Nome) {
        $E.totalPacote = 100
        switch ($Nome) {
            'inicial' { Show-TcfInicial }
            'etapa1' { Show-TcfInstalando; Set-TcfBarra 1 0.42; Set-TcfEtapaTexto ''; $U.Frase.Text = 'Preparando os arquivos…' }
            'etapa2' { Show-TcfInstalando; Set-TcfBarra 2 -1; Set-TcfEtapaTexto ''; $U.Frase.Text = 'Colocando o TCF Raio no computador…' }
            'baixando' { Show-TcfInstalando; Set-TcfBarra 4 0.43; Set-TcfEtapaTexto '157 de 366 MB  ·  falta cerca de 2 min'; $U.Frase.Text = 'Baixando o navegador que o TCF Raio usa…' }
            'navegador' { Show-TcfInstalando; Set-TcfBarra 4 1; Start-TcfPulso 4; Set-TcfEtapaTexto ''; $U.Frase.Text = 'Preparando o navegador…' }
            'abrindo' { Show-TcfInstalando; Set-TcfBarra 5 -1; Set-TcfEtapaTexto ''; $U.Frase.Text = 'Abrindo o TCF Raio… Pode levar até um minuto.' }
            'pronto' { Show-TcfInstalando; Set-TcfBarra 5 -1; Show-TcfPronto; $E.fecharEm = $null }
            'atualizado' { Show-TcfInstalando; $E.atualizado = $true; Show-TcfPronto; $E.fecharEm = $null }
            'aviso' { Show-TcfInstalando; $E.aviso = 'A instalação anterior do TCF Raio tinha parado no meio. Nada do que ela deixou foi apagado: o vínculo ficou e o resto foi guardado em «C:\Users\maria\AppData\Local\TCF Raio - guardado 2026-12-14». Se não precisar de nada de lá, pode apagar essa pasta.'; Show-TcfPronto }
            'semjanela' { Show-TcfInstalando; Show-TcfSemJanela }
            'erro' { Show-TcfInstalando; Show-TcfErro 'Exception calling "Move" with "2" argument(s): "Access to the path ''C:\Users\maria\AppData\Local\TCF Raio\programa'' is denied." Feche as janelas do TCF Raio e abra o instalador de novo.' }
            'errolongo' { Show-TcfInstalando; Show-TcfErro 'A pasta do TCF Raio tem itens que não são dele (fotos-da-obra, planilha.xlsx). Por segurança, nada foi apagado nem alterado. Para continuar: abra o Explorador de Arquivos, cole na barra de endereço o caminho abaixo e tire de lá o que for seu (ou renomeie a pasta TCF Raio para outro nome); depois abra o instalador do TCF Raio de novo. C:\Users\maria\AppData\Local\TCF Raio' }
            default { throw ('Ensaio desconhecido: ' + $Nome) }
        }
    }

    # --- ligações ---
    $janela.Add_MouseLeftButtonDown({ try { $janela.DragMove() } catch {} })
    $janela.Add_Closing({ if (!$E.podeFechar) { $_.Cancel = $true } })
    $U.Fechar.Add_Click({ $janela.Close() })
    $U.Detalhes.Add_Click({
        try {
            $registro = Join-Path $env:TEMP 'tcf-raio-instalacao.log'
            if (Test-Path -LiteralPath $registro -PathType Leaf) { Start-Process -FilePath (Join-Path ([Environment]::GetFolderPath('System')) 'notepad.exe') -ArgumentList ('"' + $registro + '"') }
        } catch { Write-TcfJanelaLog ('detalhes: ' + $_.Exception.Message) }
    })
    $U.BotaoA.Add_Click({
        try {
            if ($Ensaio) { return }
            if ($E.fase -eq 'inicial' -or $E.fase -eq 'erro') { Start-TcfInstalacao; return }
            if ($E.fase -eq 'semjanela') {
                # O mesmo atalho que o instalador acabou de criar na área de trabalho.
                $atalho = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'TCF Raio.lnk'
                if (Test-Path -LiteralPath $atalho -PathType Leaf) { Start-Process -FilePath $atalho }
                $janela.Close()
            }
        } catch {
            Write-TcfJanelaLog ('botão: ' + ($_ | Out-String))
            Show-TcfErro ''
        }
    })
    $U.BotaoB.Add_Click({ $janela.Close() })
    $relogio = New-Object Windows.Threading.DispatcherTimer
    $relogio.Interval = [TimeSpan]::FromMilliseconds(120)
    $relogio.Add_Tick({ try { Step-TcfRelogio } catch { Write-TcfJanelaLog ('relógio: ' + ($_ | Out-String)) } })
    $janela.Add_ContentRendered({
        # Aberta por um programa sem janela, ela poderia nascer atrás das outras: vem para a frente uma vez.
        try { $janela.Topmost = $true; [void]$janela.Activate(); $janela.Topmost = $false } catch {}
    })

    if ($Ensaio) { Show-TcfEnsaio $Ensaio } else { $E.totalPacote = Get-TcfTotalDoPacote; Show-TcfInicial }

    if ($Foto) {
        # Desenha fora da tela, na escala pedida (1 = 100 %, 1.25, 1.5), e grava o PNG.
        $raiz = $janela.Content
        $janela.Content = $null
        $moldura = New-Object Windows.Controls.Grid
        $moldura.Width = 592; $moldura.Height = 456
        foreach ($chave in @($janela.Resources.Keys)) { $moldura.Resources[$chave] = $janela.Resources[$chave] }
        [Windows.Documents.TextElement]::SetFontFamily($moldura, $janela.FontFamily)
        [Windows.Documents.TextElement]::SetFontSize($moldura, $janela.FontSize)
        [Windows.Documents.TextElement]::SetForeground($moldura, $janela.Foreground)
        [Windows.Media.TextOptions]::SetTextFormattingMode($moldura, 'Display')
        $moldura.UseLayoutRounding = $true
        [void]$moldura.Children.Add($raiz)
        $moldura.Measure((New-Object Windows.Size(592, 456)))
        $moldura.Arrange((New-Object Windows.Rect(0, 0, 592, 456)))
        $moldura.UpdateLayout()
        if ($Ensaio -match '^(etapa|baixando|navegador|abrindo)') { $ee = $E.etapa; $ff = $E.fracao; $E.etapa = 0; $E.fracao = -1.0; Set-TcfBarra $ee $ff; if ($Ensaio -eq 'navegador') { Start-TcfPulso 4 }; $moldura.UpdateLayout() }
        $alvo = New-Object Windows.Media.Imaging.RenderTargetBitmap([int](592 * $Escala), [int](456 * $Escala), (96 * $Escala), (96 * $Escala), [Windows.Media.PixelFormats]::Pbgra32)
        $alvo.Render($moldura)
        $png = New-Object Windows.Media.Imaging.PngBitmapEncoder
        [void]$png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($alvo))
        $arquivo = [IO.File]::Create($Foto)
        try { $png.Save($arquivo) } finally { $arquivo.Dispose() }
        exit 0
    }

    $relogio.Start()
    [void]$janela.ShowDialog()
    $relogio.Stop()
    $obs.parar = $true
    # Só Complete-TcfProcesso pode marcar o resultado validado do instalador.
    if ($E.confirmado -and $E.fase -ne 'erro') { exit 0 }
    if (!$E.iniciou -and $E.fase -eq 'inicial') { exit 10 }
    exit 11
} catch {
    Write-TcfJanelaLog (($_ | Out-String) + $_.ScriptStackTrace)
    try { $obs.parar = $true } catch {}
    if ($E.iniciou) { exit 8 }
    exit 9
}
