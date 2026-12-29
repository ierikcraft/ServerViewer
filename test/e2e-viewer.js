'use strict';
const { app } = require('electron');
app.commandLine.appendSwitch('use-mock-keychain');
app.setPath('downloads', process.env.SV_DATA);
require('../src/main');
