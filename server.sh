#!/usr/bin/sh
cd server
tsc --build
node . --verbose
