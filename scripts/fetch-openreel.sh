#!/usr/bin/env bash
set -eu
git init ../openreel-video
cd ../openreel-video
git fetch --depth=1 https://github.com/Augani/openreel-video.git 536da3d50030274a40f765375f9686529fa222b4
git checkout --detach FETCH_HEAD
