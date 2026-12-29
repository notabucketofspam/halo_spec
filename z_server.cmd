@ECHO OFF
CD server
CALL build
TITLE server

node . %*

timeout /t 100
