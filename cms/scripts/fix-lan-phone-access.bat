@echo off
:: Run as Administrator — opens Windows LAN access for CMS phone testing
net session >nul 2>&1
if errorlevel 1 (
  echo Right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)

echo Setting Wi-Fi network to Private...
powershell -NoProfile -Command "Get-NetConnectionProfile | Where-Object { $_.InterfaceAlias -eq 'Wi-Fi' } | Set-NetConnectionProfile -NetworkCategory Private"

echo Allowing inbound TCP 4173 (CMS Vite)...
netsh advfirewall firewall delete rule name="NiyoAds CMS Vite 4173" >nul 2>&1
netsh advfirewall firewall add rule name="NiyoAds CMS Vite 4173" dir=in action=allow protocol=TCP localport=4173 profile=any enable=yes

echo Allowing inbound TCP 4100 (CMS API)...
netsh advfirewall firewall delete rule name="NiyoAds CMS API 4100" >nul 2>&1
netsh advfirewall firewall add rule name="NiyoAds CMS API 4100" dir=in action=allow protocol=TCP localport=4100 profile=any enable=yes

echo.
echo Current Wi-Fi IP:
powershell -NoProfile -Command "(Get-NetIPAddress -InterfaceAlias 'Wi-Fi' -AddressFamily IPv4).IPAddress"
echo.
echo On phone open: http://THAT_IP:4173/
echo.
pause
