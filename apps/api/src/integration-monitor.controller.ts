import { BadRequestException, Body, Controller, Get, Header, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AdminTokenGuard, MachineOnly } from './admin-token.guard';
import { IntegrationMonitor } from './integration-monitor.service';

@Controller('admin/sites/:siteId/integrations')
@UseGuards(AdminTokenGuard)
export class IntegrationMonitorController {
  constructor(private readonly monitor:IntegrationMonitor) {}
  @Get('overview')
  @Header('Cache-Control','private, no-store')
  get(@Param('siteId') site:string) {return this.monitor.snapshot(site)}
  @Patch('settings')
  save(@Param('siteId') site:string,@Body() body:Parameters<IntegrationMonitor['settings']>[1]) {
    return this.monitor.settings(site,body);
  }
  @Post('check/:direction')
  async check(@Param('siteId') site:string,@Param('direction') direction:string) {
    await this.monitor.site(site);
    if(direction!=='tarifnik' && direction!=='dadata') throw new BadRequestException();
    return this.monitor.run(direction,true);
  }
}

@Controller('internal/integration-monitor')
@MachineOnly()
@UseGuards(AdminTokenGuard)
export class MonitorScheduleController {
  constructor(private readonly monitor:IntegrationMonitor) {}
  @Post() run() {return this.monitor.scheduled()}
}

@Controller('admin/integration-alerts')
@UseGuards(AdminTokenGuard)
export class IntegrationAlertsController {
  constructor(private readonly monitor:IntegrationMonitor){}
  @Get()
  @Header('Cache-Control','private, no-store')
  alerts(){return this.monitor.alerts()}
}
