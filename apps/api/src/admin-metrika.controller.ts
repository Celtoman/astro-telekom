import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AdminTokenGuard } from './admin-token.guard';
import { editorialBody, type EditorialRequest } from './admin-news.controller';
import { MetrikaSettingsService } from './metrika-settings.service';

@Controller('admin/sites/:siteId/integrations/metrika')
@UseGuards(AdminTokenGuard)
export class AdminMetrikaController {
  constructor(private readonly metrika: MetrikaSettingsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@Param('siteId') siteId: string) { return this.metrika.workspace(siteId); }

  @Patch()
  save(@Param('siteId') siteId: string, @Body() raw: unknown, @Req() req: EditorialRequest) {
    const body = editorialBody(raw, ['expectedRevision', 'config']);
    return this.metrika.save(siteId, body.expectedRevision, body.config, req.user?.id);
  }

  @Get('history')
  @Header('Cache-Control', 'private, no-store')
  history(@Param('siteId') siteId: string, @Query('before') before?: string) {
    return this.metrika.history(siteId, before === undefined ? undefined : Number(before));
  }

  @Post('restore')
  restore(@Param('siteId') siteId: string, @Body() raw: unknown, @Req() req: EditorialRequest) {
    const body = editorialBody(raw, ['expectedRevision', 'revision']);
    return this.metrika.restore(siteId, body.expectedRevision, body.revision, req.user?.id);
  }

  @Post('review')
  review(@Param('siteId') siteId: string, @Body() raw: unknown) {
    return this.metrika.review(siteId, editorialBody(raw, ['expectedRevision']).expectedRevision);
  }

  @Post('publish')
  publish(@Param('siteId') siteId: string, @Body() raw: unknown, @Req() req: EditorialRequest) {
    const body = editorialBody(raw, ['expectedRevision', 'digest', 'operationId']);
    return this.metrika.publish(siteId, body.expectedRevision, body.digest, body.operationId, req.user?.id);
  }

  @Get('operations/:id')
  @Header('Cache-Control', 'private, no-store')
  operation(@Param('siteId') siteId: string, @Param('id') id: string) { return this.metrika.operation(siteId, id); }
}
