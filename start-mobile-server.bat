@echo off
chcp 65001 >nul
title TOEIC Vocab Master - Mobile & PC Server
echo ============================================================
echo   TOEIC VOCAB MASTER (ETS 2023 - 3.705 tu vung)
echo ============================================================
echo.
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /i "IPv4"') do (
    for /f "tokens=1" %%b in ("%%a") do (
        echo   Mo tren DIEN THOAI cung mang Wi-Fi: http://%%b:8080
    )
)
echo   Mo tren MAY TINH nay              : http://localhost:8080
echo.
echo   Meo: Tren dien thoai, bam "Them vao man hinh chinh" (Add to Home Screen)
echo        de dung nhu ung dung Offline!
echo   Nhan Ctrl+C de tat server khi hoc xong.
echo ============================================================
echo.
start "" http://localhost:8080
python -m http.server 8080 --directory "%~dp0app"
pause
