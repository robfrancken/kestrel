import type { Page } from '@playwright/test';

import { CodeApplet } from './code';
import { ConnectionForm } from './connection-form';
import { DeployApplet } from './deploy';
import { ConfirmDialog, EditsReview, Prompts, ReviewSqlDialog } from './dialogs';
import { Editor } from './editor';
import { Explorer } from './explorer';
import { Grid } from './grid';
import { Home } from './home';
import { JobsPanel } from './jobs';
import { LinkSheet } from './links';
import { MonitorApplet } from './monitor';
import { Network } from './network';
import { OpenAnything } from './open-anything';
import { PasteRows } from './paste-rows';
import { PlanView } from './plan';
import { ReviewApplet } from './review';
import { RowDetail } from './row-detail';
import { Safety } from './safety';
import { Charts } from './charts';
import { ErDiagram } from './er-diagram';
import { SchemaDiff } from './schema-diff';
import { ServerActivity } from './server-activity';
import { Settings } from './settings';
import { Shell } from './shell';
import { SitesApplet } from './sites';
import { Snippets } from './snippets';
import { Structure } from './structure';
import { TableBrowser } from './table-browser';
import { Timeline } from './timeline';
import { Transfer } from './transfer';
import { Users } from './users';
import { Welcome } from './welcome';

export {
  CodeApplet,
  ConfirmDialog,
  ConnectionForm,
  DeployApplet,
  Editor,
  EditsReview,
  Charts,
  ErDiagram,
  Explorer,
  Grid,
  Home,
  JobsPanel,
  LinkSheet,
  MonitorApplet,
  Network,
  OpenAnything,
  PasteRows,
  PlanView,
  Prompts,
  ReviewApplet,
  ReviewSqlDialog,
  RowDetail,
};
export {
  Safety,
  SchemaDiff,
  ServerActivity,
  Settings,
  Shell,
  SitesApplet,
  Snippets,
  Structure,
  TableBrowser,
  Timeline,
  Transfer,
  Users,
  Welcome,
};

/** One of each page object for a window. */
export function pagesFor(page: Page) {
  return {
    shell: new Shell(page),
    home: new Home(page),
    welcome: new Welcome(page),
    form: new ConnectionForm(page),
    explorer: new Explorer(page),
    openAnything: new OpenAnything(page),
    grid: new Grid(page),
    editor: new Editor(page),
    confirm: new ConfirmDialog(page),
    reviewSql: new ReviewSqlDialog(page),
    editsReview: new EditsReview(page),
    tableBrowser: new TableBrowser(page),
    rowDetail: new RowDetail(page),
    pasteRows: new PasteRows(page),
    plan: new PlanView(page),
    activity: new ServerActivity(page),
    users: new Users(page),
    transfer: new Transfer(page),
    prompts: new Prompts(page),
    jobs: new JobsPanel(page),
    safety: new Safety(page),
    settings: new Settings(page),
    network: new Network(page),
    structure: new Structure(page),
    schemaDiff: new SchemaDiff(page),
    erDiagram: new ErDiagram(page),
    charts: new Charts(page),
    snippets: new Snippets(page),
    links: new LinkSheet(page),
    timeline: new Timeline(page),
    code: new CodeApplet(page),
    review: new ReviewApplet(page),
    sites: new SitesApplet(page),
    deploy: new DeployApplet(page),
    monitor: new MonitorApplet(page),
  };
}

export type Pages = ReturnType<typeof pagesFor>;
