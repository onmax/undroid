#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Guest side (Alpine), sourced by the scripts that look into the running
# Android (. /mnt/host/android-ns.sh). Defines:
#   IPID  the pid of Android's init (second stage) as Alpine sees it, empty
#         when Android is not running
#   CH    a command prefix that runs a program as Android's processes see the
#         system: init's mount, PID and UTS namespaces (the three that
#         android-init.sh unshares; the network is Alpine's), its root and its
#         working directory. nsenter's full path, so it also works after env -i.
IPID=$(ps -o pid,args | awk '$2 == "/system/bin/init" && $3 == "second_stage" {print $1; exit}')
# shellcheck disable=SC2034 # used by the script that sources this one
CH="$(command -v nsenter) -t $IPID -m -p -u -r -w"
