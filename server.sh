#!/usr/bin/sh
cd server
tsc --build
node . --trace --log-topics all
